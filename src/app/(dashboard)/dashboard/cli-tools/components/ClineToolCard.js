"use client";

import EditorToolCard from "./EditorToolCard";

function manualFiles(endpoint, [model]) {
  return [
    {
      filename: "~/.cline/data/globalState.json",
      data: {
        actModeApiProvider: "openai", planModeApiProvider: "openai",
        openAiBaseUrl: endpoint.slice(0, -3), openAiModelId: model, planModeOpenAiModelId: model,
      },
    },
    { filename: "~/.cline/data/secrets.json", withKey: openAiApiKey => ({ openAiApiKey }) },
  ];
}

export default function ClineToolCard(props) {
  return <EditorToolCard {...props} endpoint="/api/cli-tools/cline-settings" manualFiles={manualFiles} installUrl="https://docs.cline.bot/" />;
}
