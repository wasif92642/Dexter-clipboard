// Turns input messages from the viewer into commands for this PC's input helper.
// These messages come over the network, so everything is checked here and only
// numbers and names from fixed tables ever reach a helper process.

// KeyboardEvent.code -> [Windows virtual-key code, X11 keysym]
const KEYS = {
  Backspace: [8, 'BackSpace'], Tab: [9, 'Tab'], Enter: [13, 'Return'], NumpadEnter: [13, 'KP_Enter'],
  ShiftLeft: [160, 'Shift_L'], ShiftRight: [161, 'Shift_R'], ControlLeft: [162, 'Control_L'], ControlRight: [163, 'Control_R'],
  AltLeft: [164, 'Alt_L'], AltRight: [165, 'Alt_R'], MetaLeft: [91, 'Super_L'], MetaRight: [92, 'Super_R'],
  CapsLock: [20, 'Caps_Lock'], Escape: [27, 'Escape'], Space: [32, 'space'],
  PageUp: [33, 'Prior'], PageDown: [34, 'Next'], End: [35, 'End'], Home: [36, 'Home'],
  ArrowLeft: [37, 'Left'], ArrowUp: [38, 'Up'], ArrowRight: [39, 'Right'], ArrowDown: [40, 'Down'],
  Insert: [45, 'Insert'], Delete: [46, 'Delete'], ContextMenu: [93, 'Menu'],
  Semicolon: [186, 'semicolon'], Equal: [187, 'equal'], Comma: [188, 'comma'], Minus: [189, 'minus'],
  Period: [190, 'period'], Slash: [191, 'slash'], Backquote: [192, 'grave'],
  BracketLeft: [219, 'bracketleft'], Backslash: [220, 'backslash'], BracketRight: [221, 'bracketright'], Quote: [222, 'apostrophe'],
  NumpadMultiply: [106, 'KP_Multiply'], NumpadAdd: [107, 'KP_Add'], NumpadSubtract: [109, 'KP_Subtract'],
  NumpadDecimal: [110, 'KP_Decimal'], NumpadDivide: [111, 'KP_Divide'],
};
for (let i = 0; i < 26; i++) KEYS['Key' + String.fromCharCode(65 + i)] = [65 + i, String.fromCharCode(97 + i)];
for (let i = 0; i <= 9; i++) {
  KEYS['Digit' + i] = [48 + i, String(i)];
  KEYS['Numpad' + i] = [96 + i, 'KP_' + i];
}
for (let i = 1; i <= 12; i++) KEYS['F' + i] = [111 + i, 'F' + i];

const BUTTONS = [0, 1, 2]; // left, middle, right (as in MouseEvent.button)
const unit = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null);

// returns a clean event, or null to ignore it
function parseInput(message) {
  if (!message || typeof message !== 'object') return null;
  const { type } = message;
  if (type === 'move' || type === 'down' || type === 'up') {
    const x = unit(message.x); const y = unit(message.y);
    if (x === null || y === null) return null;
    if (type === 'move') return { type, x, y };
    return BUTTONS.includes(message.button) ? { type, x, y, button: message.button } : null;
  }
  if (type === 'wheel') {
    const steps = Math.trunc(Number(message.steps));
    return steps ? { type, steps: Math.max(-10, Math.min(10, steps)) } : null;
  }
  if (type === 'keydown' || type === 'keyup') {
    return Object.hasOwn(KEYS, message.code) ? { type, code: message.code } : null;
  }
  return null;
}

// Windows places the pointer across all monitors together, so convert a position on the
// shared monitor into a position on that whole area. screen: {x,y,width,height,desktop}
function onDesktop(e, screen) {
  if (!('x' in e)) return e;
  const d = screen.desktop;
  return {
    ...e,
    x: (screen.x - d.x + e.x * (screen.width - 1)) / (d.width - 1),
    y: (screen.y - d.y + e.y * (screen.height - 1)) / (d.height - 1),
  };
}

// one line for platform/input-helper.ps1; x and y are 0..65535 across all monitors
function windowsCommand(e) {
  const at = () => `${Math.round(e.x * 65535)} ${Math.round(e.y * 65535)}`;
  if (e.type === 'move') return `move ${at()}`;
  if (e.type === 'down' || e.type === 'up') return `${e.type} ${at()} ${e.button}`;
  if (e.type === 'wheel') return `wheel ${-e.steps * 120}`; // Windows: positive scrolls up
  return `${e.type} ${KEYS[e.code][0]}`;
}

// xdotool arguments; screen is the main display in physical pixels {x, y, width, height}
function xdotoolArgs(e, screen) {
  const move = () => ['mousemove', String(screen.x + Math.round(e.x * (screen.width - 1))), String(screen.y + Math.round(e.y * (screen.height - 1)))];
  const button = () => String(e.button + 1);
  if (e.type === 'move') return move();
  if (e.type === 'down') return [...move(), 'mousedown', button()];
  if (e.type === 'up') return [...move(), 'mouseup', button()];
  if (e.type === 'wheel') return ['click', '--repeat', String(Math.abs(e.steps)), e.steps > 0 ? '5' : '4'];
  return [e.type, KEYS[e.code][1]];
}

module.exports = { parseInput, onDesktop, windowsCommand, xdotoolArgs, KEYS };
