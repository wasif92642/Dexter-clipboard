// The app logo (drawn by scripts/make-icon.js).
const path = require('path');

const asset = (name) => path.join(__dirname, '..', 'assets', name);

module.exports = { APP_ICON: asset('icon.png'), TRAY_ICON: asset('tray.png') };
