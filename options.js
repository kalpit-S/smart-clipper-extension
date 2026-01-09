// Smart Clipper - Options Page Script

const openrouterModelEl = document.getElementById('openrouterModel');
const apiKeyEl = document.getElementById('apiKey');
const toggleKeyBtn = document.getElementById('toggleKey');
const testKeyBtn = document.getElementById('testKeyBtn');
const testKeyStatusEl = document.getElementById('testKeyStatus');
const outputMethodEl = document.getElementById('outputMethod');
const downloadFieldsEl = document.getElementById('downloadFields');
const obsidianFieldsEl = document.getElementById('obsidianFields');
const obsidianFolderFieldEl = document.getElementById('obsidianFolderField');
const obsidianFolderSelectEl = document.getElementById('obsidianFolderSelect');
const obsidianFolderCustomEl = document.getElementById('obsidianFolderCustom');
const addFolderPresetBtn = document.getElementById('addFolderPreset');
const outputFolderEl = document.getElementById('outputFolder');
const obsidianVaultEl = document.getElementById('obsidianVault');
const obsidianFolderEl = document.getElementById('obsidianFolder');
const extractMetadataEl = document.getElementById('extractMetadata');
const showOverlayEl = document.getElementById('showOverlay');
const overlaySecondsEl = document.getElementById('overlaySeconds');
const shortcutsBtn = document.getElementById('shortcutsBtn');
const saveBtn = document.getElementById('saveBtn');
const toast = document.getElementById('toast');
const MAX_FOLDER_PRESETS = 20;

let obsidianFolderPresets = [];

// Toggle API key visibility
toggleKeyBtn.addEventListener('click', () => {
  const isPassword = apiKeyEl.type === 'password';
  apiKeyEl.type = isPassword ? 'text' : 'password';
  toggleKeyBtn.textContent = isPassword ? 'Hide' : 'Show';
});

// Show/hide output fields based on method
function updateOutputVisibility() {
  const isObsidian = outputMethodEl.value === 'obsidian';
  downloadFieldsEl.style.display = isObsidian ? 'none' : 'block';
  obsidianFieldsEl.style.display = isObsidian ? 'block' : 'none';
  obsidianFolderFieldEl.style.display = isObsidian ? 'block' : 'none';
}

outputMethodEl.addEventListener('change', updateOutputVisibility);

function normalizeFolderValue(value) {
  return (value || '').trim();
}

function buildFolderSelect() {
  if (!obsidianFolderSelectEl) return;

  const currentValue = normalizeFolderValue(obsidianFolderEl.value);
  const presets = obsidianFolderPresets
    .map(normalizeFolderValue)
    .filter(Boolean);

  const unique = [];
  const seen = new Set();
  presets.forEach((preset) => {
    if (seen.has(preset)) return;
    seen.add(preset);
    unique.push(preset);
  });

  obsidianFolderSelectEl.innerHTML = '';

  const options = [
    { value: '', label: 'Vault root' },
    ...unique.map(value => ({ value, label: value })),
    { value: '__custom__', label: 'Custom...' }
  ];

  options.forEach(option => {
    const el = document.createElement('option');
    el.value = option.value;
    el.textContent = option.label;
    obsidianFolderSelectEl.appendChild(el);
  });

  if (currentValue && seen.has(currentValue)) {
    obsidianFolderSelectEl.value = currentValue;
    obsidianFolderCustomEl.style.display = 'none';
  } else if (!currentValue) {
    obsidianFolderSelectEl.value = '';
    obsidianFolderCustomEl.style.display = 'none';
  } else {
    obsidianFolderSelectEl.value = '__custom__';
    obsidianFolderCustomEl.style.display = 'flex';
  }
}

obsidianFolderSelectEl.addEventListener('change', () => {
  const selected = obsidianFolderSelectEl.value;
  if (selected === '__custom__') {
    obsidianFolderCustomEl.style.display = 'flex';
    obsidianFolderEl.focus();
    return;
  }

  obsidianFolderCustomEl.style.display = 'none';
  obsidianFolderEl.value = selected;
});

// Show toast notification
function showToast(message, isError = false) {
  toast.textContent = message;
  toast.className = `toast ${isError ? 'error' : ''} show`;

  setTimeout(() => {
    toast.className = 'toast';
  }, 3000);
}

// Load settings
async function loadSettings() {
  const settings = await chrome.runtime.sendMessage({ action: 'getSettings' });

  openrouterModelEl.value = settings.openrouterModel || 'google/gemini-3-flash-preview';
  apiKeyEl.value = settings.apiKey || '';
  outputMethodEl.value = settings.outputMethod || 'download';
  outputFolderEl.value = settings.outputFolder || 'clips';
  obsidianVaultEl.value = settings.obsidianVault || '';
  obsidianFolderEl.value = settings.obsidianFolder || '';
  obsidianFolderPresets = Array.isArray(settings.obsidianFolderPresets)
    ? settings.obsidianFolderPresets
    : [];
  extractMetadataEl.checked = settings.extractMetadata !== false;
  showOverlayEl.checked = settings.showOverlay !== false;
  overlaySecondsEl.value = String(
    Number.isFinite(settings.overlaySeconds) ? settings.overlaySeconds : 15
  );

  buildFolderSelect();
  updateOutputVisibility();
}

// Save settings
saveBtn.addEventListener('click', async () => {
  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving...';

  let overlaySeconds = parseInt(overlaySecondsEl.value, 10);
  if (!Number.isFinite(overlaySeconds)) overlaySeconds = 15;
  overlaySeconds = Math.max(0, overlaySeconds);

  let obsidianFolder = normalizeFolderValue(obsidianFolderEl.value);
  if (obsidianFolderSelectEl.value === '__custom__') {
    obsidianFolder = normalizeFolderValue(obsidianFolderEl.value);
  } else {
    obsidianFolder = normalizeFolderValue(obsidianFolderSelectEl.value);
    obsidianFolderEl.value = obsidianFolder;
  }

  if (obsidianFolder) {
    if (!obsidianFolderPresets.includes(obsidianFolder)) {
      obsidianFolderPresets.push(obsidianFolder);
    }
  }

  obsidianFolderPresets = obsidianFolderPresets
    .map(normalizeFolderValue)
    .filter(Boolean)
    .filter((value, idx, arr) => arr.indexOf(value) === idx)
    .slice(-MAX_FOLDER_PRESETS);

  const settings = {
    openrouterModel: openrouterModelEl.value.trim() || 'google/gemini-3-flash-preview',
    apiKey: apiKeyEl.value.trim(),
    outputMethod: outputMethodEl.value,
    outputFolder: outputFolderEl.value.trim() || 'clips',
    obsidianVault: obsidianVaultEl.value.trim(),
    obsidianFolder,
    obsidianFolderPresets,
    extractMetadata: extractMetadataEl.checked,
    showOverlay: showOverlayEl.checked,
    overlaySeconds
  };

  try {
    const result = await chrome.runtime.sendMessage({
      action: 'saveSettings',
      settings
    });

    if (result.ok) {
      showToast('Settings saved!');
    } else {
      showToast(result.error || 'Failed to save', true);
    }
  } catch (e) {
    showToast(e.message, true);
  }

  saveBtn.disabled = false;
  saveBtn.textContent = 'Save Settings';
});

addFolderPresetBtn.addEventListener('click', () => {
  const value = normalizeFolderValue(obsidianFolderEl.value);
  if (!value) {
    showToast('Enter a folder path first.', true);
    return;
  }

  if (!obsidianFolderPresets.includes(value)) {
    obsidianFolderPresets.push(value);
  }

  obsidianFolderPresets = obsidianFolderPresets
    .map(normalizeFolderValue)
    .filter(Boolean)
    .filter((v, idx, arr) => arr.indexOf(v) === idx)
    .slice(-MAX_FOLDER_PRESETS);

  buildFolderSelect();
  obsidianFolderSelectEl.value = value;
  obsidianFolderCustomEl.style.display = 'none';
  showToast('Folder added to menu.');
});

// Test OpenRouter key/model
testKeyBtn.addEventListener('click', async () => {
  testKeyBtn.disabled = true;
  testKeyStatusEl.textContent = 'Testing...';

  const apiKey = apiKeyEl.value.trim();
  const model = openrouterModelEl.value.trim() || 'google/gemini-3-flash-preview';

  if (!apiKey) {
    testKeyStatusEl.textContent = 'Enter an API key first.';
    testKeyBtn.disabled = false;
    return;
  }

  try {
    const result = await chrome.runtime.sendMessage({
      action: 'testOpenRouter',
      apiKey,
      model
    });

    if (result.ok) {
      testKeyStatusEl.textContent = 'OK';
      showToast('OpenRouter key works!');
    } else {
      testKeyStatusEl.textContent = 'Failed';
      showToast(result.error || 'Test failed', true);
    }
  } catch (e) {
    testKeyStatusEl.textContent = 'Failed';
    showToast(e.message || 'Test failed', true);
  }

  testKeyBtn.disabled = false;
});

// Open keyboard shortcuts page
shortcutsBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

// Save on Enter in text fields
[apiKeyEl, outputFolderEl, openrouterModelEl, obsidianFolderEl, overlaySecondsEl].forEach(el => {
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      saveBtn.click();
    }
  });
});

// Initialize
loadSettings();
