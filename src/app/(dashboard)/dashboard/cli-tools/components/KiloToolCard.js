"use client";

import EditorToolCard from "./EditorToolCard";

function manualFiles(baseUrl, [model]) {
  return [{
    filename: "~/.local/share/kilo/auth.json",
    withKey: apiKey => ({ "openai-compatible": { type: "api-key", apiKey, baseUrl, model } }),
  }];
}

export default function KiloToolCard(props) {
  return <EditorToolCard {...props} endpoint="/api/cli-tools/kilo-settings" manualFiles={manualFiles} installUrl="https://kilocode.ai" />;
}
