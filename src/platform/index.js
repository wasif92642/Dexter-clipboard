// Picks the paste helper for this operating system.
const { createWindowsHelper } = require('./windows-helper');
const { createLinuxHelper } = require('./linux-helper');

// used in test mode: automated tests must never send input to real windows
const inertHelper = { start() {}, stop() {}, send: async () => 'disabled' };

function createHelper({ dataDir, testMode }) {
  if (testMode) return inertHelper;
  return process.platform === 'linux' ? createLinuxHelper() : createWindowsHelper(dataDir);
}

module.exports = { createHelper };
