"use client";

import EditorToolCard from "./EditorToolCard";

function manualFiles(endpoint, models) {
  const url = `${endpoint}/chat/completions#models.ai.azure.com`;
  return [{
    filename: "VS Code User/chatLanguageModels.json",
    withKey: apiKey => [{
      name: "Kitsune Router", vendor: "azure", apiKey,
      models: models.map(id => ({
        id, name: id, url, toolCalling: true, vision: false, maxInputTokens: 128000, maxOutputTokens: 16000,
      })),
    }],
  }];
}

export default function CopilotToolCard(props) {
  return <EditorToolCard {...props} endpoint="/api/cli-tools/copilot-settings" multiple manualFiles={manualFiles} />;
}
