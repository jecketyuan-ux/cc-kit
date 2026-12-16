export const DEFAULT_SETTINGS_JSON = `{
  "$schema": "https://json.schemastore.org/claude-code-settings.json",
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "echo \\"[cc-kit] Project skills: .claude/skills/. Hooks: .claude/settings.json. To check changes to either: npx @jecket_ai/cc-kit doctor\\""
          }
        ]
      }
    ]
  }
}
`;
