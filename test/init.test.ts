import { describe, expect, it } from "vitest";
import { mergeHooksIntoSettings } from "../src/commands/init.js";
import { DEFAULT_SETTINGS_JSON } from "../src/templates/settings.js";

describe("mergeHooksIntoSettings", () => {
  it("adds cc-kit hooks and keeps all other keys in order", () => {
    const existing = `${JSON.stringify({ model: "opus", hooks: { Stop: [] }, permissions: { deny: ["Read(.env)"] } }, null, 2)}\n`;
    const merged = JSON.parse(mergeHooksIntoSettings(existing, DEFAULT_SETTINGS_JSON));
    expect(Object.keys(merged)).toEqual(["model", "hooks", "permissions"]);
    expect(merged.permissions).toEqual({ deny: ["Read(.env)"] });
    expect(Object.keys(merged.hooks)).toEqual(["Stop", "SessionStart", "PostToolUse"]);
  });

  it("returns the text unchanged when the hooks are already there", () => {
    const once = mergeHooksIntoSettings("{}", DEFAULT_SETTINGS_JSON);
    expect(mergeHooksIntoSettings(once, DEFAULT_SETTINGS_JSON)).toBe(once);
    expect(mergeHooksIntoSettings(DEFAULT_SETTINGS_JSON, DEFAULT_SETTINGS_JSON)).toBe(DEFAULT_SETTINGS_JSON);
  });

  it("adds a group when the same command is registered under a different matcher", () => {
    const template = JSON.parse(DEFAULT_SETTINGS_JSON);
    const handler = template.hooks.PostToolUse[0].hooks[0];
    const existing = JSON.stringify({ hooks: { PostToolUse: [{ matcher: "Write", hooks: [handler] }] } });
    const merged = JSON.parse(mergeHooksIntoSettings(existing, DEFAULT_SETTINGS_JSON));
    expect(merged.hooks.PostToolUse).toHaveLength(2);
  });

  it("treats a template without hooks as nothing to merge and rejects malformed templates", () => {
    expect(mergeHooksIntoSettings('{"a": 1}', "{}")).toBe('{"a": 1}');
    expect(() => mergeHooksIntoSettings("{}", "{ nope")).toThrow(/hooks template is not valid JSON/);
    expect(() => mergeHooksIntoSettings("{}", '{"hooks": []}')).toThrow(/`hooks` is an object/);
    expect(() => mergeHooksIntoSettings("{}", '{"hooks": {"Stop": {}}}')).toThrow(/"hooks.Stop" must be an array/);
  });

  it("refuses input it cannot merge safely", () => {
    expect(() => mergeHooksIntoSettings("{ nope", DEFAULT_SETTINGS_JSON)).toThrow(/not valid JSON/);
    expect(() => mergeHooksIntoSettings("[]", DEFAULT_SETTINGS_JSON)).toThrow(/JSON object/);
    expect(() => mergeHooksIntoSettings('{"hooks": []}', DEFAULT_SETTINGS_JSON)).toThrow(/"hooks" .* is not an object/);
    expect(() => mergeHooksIntoSettings('{"hooks": {"SessionStart": {}}}', DEFAULT_SETTINGS_JSON)).toThrow(
      /"hooks.SessionStart" .* is not an array/,
    );
  });
});
