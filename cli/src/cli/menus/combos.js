const api = require("../api/client");
const { prompt, confirm, pause } = require("../utils/input");
const { clearScreen, showStatus } = require("../utils/display");
const { terminalText, truncate } = require("../utils/format");
const { selectModelFromList } = require("../utils/modelSelector");
const { showMenuWithBack } = require("../utils/menuHelper");

// Keep the exact ID separate from the shortened terminal label. Inventory
// records also contain display names and metadata, neither of which is a route.
function modelId(value) {
  if (typeof value === "string") return value.trim();
  if (typeof value?.fullModel === "string") return value.fullModel.trim();
  const model = value?.model ?? value?.id;
  if (typeof model !== "string" || !model.trim()) return "";
  const provider = typeof value.provider === "string" && value.provider.trim();
  return provider ? `${provider}/${model.trim()}` : model.trim();
}

function formatChain(combo) {
  return Array.isArray(combo.models)
    ? combo.models.map(value => terminalText(modelId(value)) || "(invalid model)").join(" → ")
    : "";
}

/**
 * Show actions for a specific combo
 * @param {Object} combo - Combo object
 * @param {Array<string>} breadcrumb - Breadcrumb path
 */
async function showComboActions(combo, breadcrumb = []) {
  const name = terminalText(combo.name);
  const id = Number.isSafeInteger(combo.id) ? String(combo.id) : combo.id;
  await showMenuWithBack({
    title: `Combo: ${name}`,
    breadcrumb: [...breadcrumb, name],
    headerContent: `Name: ${name}\nModels: ${formatChain(combo)}`,
    items: [
      {
        label: "Edit Combo",
        action: async () => {
          await handleEditSingleCombo(combo, id);
          return false; // Refresh the list before another edit or deletion.
        }
      },
      {
        label: "Delete Combo",
        action: async () => {
          await handleDeleteSingleCombo(combo, id);
          return false; // Exit after delete
        }
      }
    ]
  });
}

/**
 * Handle editing a single combo
 * @param {Object} combo - Combo to edit
 */
async function handleEditSingleCombo(combo, id) {
  clearScreen();
  console.log(`\n✏️  Edit Combo: ${terminalText(combo.name)}\n`);
  
  const newName = await prompt(`New name (Enter to keep "${terminalText(combo.name)}"): `);
  console.log("\nCurrent models: " + formatChain(combo));
  console.log("\nSelect models for this combo (add one by one):");
  
  const models = [];
  let addMore = true;
  
  while (addMore) {
    const currentChain = models.length > 0 ? models.map(terminalText).join(" → ") : "None";
    const model = await selectModelFromList(`Add Model #${models.length + 1}`, `Chain: ${currentChain}`);
    
    if (model) {
      models.push(model);
      console.log(`\n✓ Added: ${terminalText(model)}`);
      console.log(`Current chain: ${models.map(terminalText).join(" → ")}\n`);
      
      const continueAdding = await confirm("Add another model?");
      addMore = continueAdding;
    } else {
      addMore = false;
    }
  }
  
  // A rename must not resubmit or flatten legacy members. Cancelling model
  // selection with no name change is not a write.
  const patch = {};
  if (newName && newName !== combo.name) patch.name = newName;
  if (models.length) patch.models = models;
  if (!patch.name && !patch.models) return;
  const result = await api.updateCombo(id, patch, combo.updatedAt);
  
  if (result.success) {
    showStatus("Combo updated!", "success");
  } else {
    showStatus(`Update failed: ${result.error}`, "error");
  }
  await pause();
}

/**
 * Handle deleting a single combo
 * @param {Object} combo - Combo to delete
 */
async function handleDeleteSingleCombo(combo, id) {
  const confirmed = await confirm(`Delete combo "${terminalText(combo.name)}"?`);
  if (confirmed) {
    const result = await api.deleteCombo(id, combo.updatedAt);
    if (result.success) {
      showStatus("Combo deleted!", "success");
    } else {
      showStatus(`Delete failed: ${result.error}`, "error");
    }
    await pause();
  }
}

/**
 * Main combos menu - list all combos and actions
 * @param {Array<string>} breadcrumb - Breadcrumb path
 */
async function showCombosMenu(breadcrumb = []) {
  const { showListMenu } = require("../utils/menuHelper");
  
  await showListMenu({
    title: "🔀 Combos Management",
    breadcrumb,
    fetchItems: async () => {
      const result = await api.getCombos();
      if (!result.success) {
        clearScreen();
        showStatus(`Failed to load combos: ${result.error}`, "error");
        await pause();
        return null;
      }
      return { items: result.data.combos || [] };
    },
    formatItem: (combo) => {
      return `${terminalText(combo.name)}: ${truncate(formatChain(combo), 35)}`;
    },
    onSelect: async (combo) => {
      await showComboActions(combo, breadcrumb);
    },
    createAction: {
      label: "Create New Combo",
      action: async () => {
        await handleCreateCombo();
      }
    }
  });
}

/**
 * Create new combo
 */
async function handleCreateCombo() {
  clearScreen();
  
  showStatus("Create New Combo", "info");
  console.log();
  
  // Get combo name
  const name = await prompt("Combo name: ");
  if (!name) {
    showStatus("Combo name is required", "error");
    await pause();
    return;
  }
  
  // Fetch available models
  showStatus("Loading available models...", "info");
  const modelsResult = await api.getModels();
  
  if (!modelsResult.success) {
    showStatus(`Failed to load models: ${modelsResult.error}`, "error");
    await pause();
    return;
  }
  
  const availableModels = modelsResult.data.models.map(modelId).filter(id =>
    /^[^/\s]+\/[^/\s]/.test(id) && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(id));
  
  if (availableModels.length === 0) {
    showStatus("No models available. Please add providers first.", "warning");
    await pause();
    return;
  }
  
  // Select models for chain
  const selectedModels = [];
  
  console.log();
  showStatus("Select models for the chain (minimum 2)", "info");
  
  while (true) {
    clearScreen();
    console.log(`Creating combo: ${terminalText(name)}`);
    console.log(`Selected models (${selectedModels.length}):`);
    
    if (selectedModels.length > 0) {
      selectedModels.forEach((m, i) => {
        console.log(`  ${i + 1}. ${terminalText(m)}`);
      });
    } else {
      console.log("  (none)");
    }
    
    console.log();
    console.log("Available models:");
    availableModels.forEach((m, i) => {
      console.log(`  ${i + 1}. ${terminalText(m)}`);
    });
    
    console.log();
    console.log("Actions:");
    console.log("  - Enter number to add model");
    console.log("  - Type 'done' to finish (min 2 models)");
    console.log("  - Type 'cancel' to abort");
    
    const input = await prompt("\nAction: ");
    
    if (input.toLowerCase() === "cancel") {
      showStatus("Cancelled", "warning");
      await pause();
      return;
    }
    
    if (input.toLowerCase() === "done") {
      if (selectedModels.length < 2) {
        showStatus("Please select at least 2 models", "error");
        await pause();
        continue;
      }
      break;
    }
    
    const num = Number(input);
    if (!Number.isSafeInteger(num) || num < 1 || num > availableModels.length) {
      showStatus("Invalid model number", "error");
      await pause();
      continue;
    }
    
    selectedModels.push(availableModels[num - 1]);
  }
  
  // Create combo
  showStatus("Creating combo...", "info");
  
  const createResult = await api.createCombo({
    name,
    models: selectedModels
  });
  
  if (!createResult.success) {
    showStatus(`Failed to create combo: ${createResult.error}`, "error");
    await pause();
    return;
  }
  
  showStatus(`Combo "${terminalText(name)}" created successfully!`, "success");
  await pause();
}

module.exports = { showCombosMenu };
