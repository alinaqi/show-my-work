import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  ConfigError,
  DEFAULTS,
  ENV_VARS,
  loadConfig,
  validateConfig,
} from "../src/config.js";

const NO_ENV = {};

/**
 * Asserts that `fn` throws a ConfigError that names exactly `field`, carries
 * the optional `envVar` it came from, and whose message includes the field
 * name plus any extra fragments.
 */
function assertConfigError(fn, field, { envVar, messageIncludes = [] } = {}) {
  assert.throws(fn, (error) => {
    assert.ok(
      error instanceof ConfigError,
      `expected a ConfigError, got ${error?.constructor?.name}: ${error?.message}`,
    );
    assert.ok(error instanceof Error);
    assert.equal(error.name, "ConfigError");
    assert.equal(error.code, "ERR_SHOW_MY_WORK_CONFIG");
    assert.equal(error.field, field, `expected field "${field}", got "${error.field}"`);
    if (envVar !== undefined) {
      assert.equal(error.envVar, envVar);
    }
    assert.ok(
      error.message.includes(field),
      `error message must name the field, got: "${error.message}"`,
    );
    for (const fragment of messageIncludes) {
      assert.ok(
        error.message.includes(fragment),
        `error message must include "${fragment}", got: "${error.message}"`,
      );
    }
    return true;
  });
}

describe("ConfigError", () => {
  it("is a typed error carrying the offending field", () => {
    const error = new ConfigError("boom", { field: "input.path" });
    assert.ok(error instanceof Error);
    assert.ok(error instanceof ConfigError);
    assert.equal(error.name, "ConfigError");
    assert.equal(error.message, "boom");
    assert.equal(error.field, "input.path");
    assert.equal(error.envVar, undefined);
    assert.equal(error.code, "ERR_SHOW_MY_WORK_CONFIG");
  });

  it("exposes the env var a bad value came from", () => {
    const error = new ConfigError("boom", {
      field: "render.width",
      envVar: "SHOW_MY_WORK_RENDER_WIDTH",
    });
    assert.equal(error.envVar, "SHOW_MY_WORK_RENDER_WIDTH");
  });
});

describe("ENV_VARS", () => {
  it("lists the SHOW_MY_WORK_* environment variables", () => {
    assert.equal(ENV_VARS.inputPath, "SHOW_MY_WORK_INPUT_PATH");
    assert.equal(ENV_VARS.inputGlob, "SHOW_MY_WORK_INPUT_GLOB");
    assert.equal(ENV_VARS.redactPresets, "SHOW_MY_WORK_REDACT_PRESETS");
    assert.equal(ENV_VARS.redactBlurStrength, "SHOW_MY_WORK_REDACT_BLUR_STRENGTH");
    assert.equal(ENV_VARS.renderTemplate, "SHOW_MY_WORK_RENDER_TEMPLATE");
    assert.equal(ENV_VARS.renderWidth, "SHOW_MY_WORK_RENDER_WIDTH");
    assert.equal(ENV_VARS.publishUrl, "SHOW_MY_WORK_PUBLISH_URL");
    assert.equal(ENV_VARS.publishDir, "SHOW_MY_WORK_PUBLISH_DIR");
    assert.equal(Object.isFrozen(ENV_VARS), true);
  });
});

describe("loadConfig defaults", () => {
  it("applies the defaults when no options and no env are set", () => {
    const config = loadConfig(undefined, NO_ENV);
    assert.deepEqual(config, DEFAULTS);
    assert.notEqual(config, DEFAULTS);
  });

  it("describes the input, redact, render and publish sections", () => {
    const config = loadConfig(undefined, NO_ENV);
    assert.equal(config.input.path, "screenshots");
    assert.equal(config.input.glob, "**/*.{png,jpg,jpeg}");
    assert.deepEqual(config.redact.presets, ["email", "token"]);
    assert.deepEqual(config.redact.regions, []);
    assert.equal(config.redact.blurStrength, 12);
    assert.equal(config.render.template, "default");
    assert.equal(config.render.width, 1280);
    assert.deepEqual(config.publish.targets, [{ kind: "fs", dir: "dist/proof" }]);
  });

  it("returns a deeply frozen config", () => {
    const config = loadConfig(
      { redact: { regions: [{ pattern: "sk-[a-z]+", label: "api key" }] } },
      NO_ENV,
    );
    assert.equal(Object.isFrozen(config), true);
    assert.equal(Object.isFrozen(config.input), true);
    assert.equal(Object.isFrozen(config.redact), true);
    assert.equal(Object.isFrozen(config.redact.regions), true);
    assert.equal(Object.isFrozen(config.redact.regions[0]), true);
    assert.equal(Object.isFrozen(config.publish), true);
    assert.equal(Object.isFrozen(config.publish.targets), true);
    assert.equal(Object.isFrozen(config.publish.targets[0]), true);
    assert.throws(() => {
      config.input.path = "nope";
    }, TypeError);
    assert.throws(() => {
      config.publish.targets.push({});
    }, TypeError);
  });

  it("does not mutate DEFAULTS", () => {
    const snapshot = structuredClone(DEFAULTS);
    loadConfig(
      {
        input: { path: "other" },
        publish: { targets: [{ kind: "url", url: "https://proofs.example.com/hook" }] },
      },
      {
        SHOW_MY_WORK_RENDER_WIDTH: "800",
        SHOW_MY_WORK_REDACT_BLUR_STRENGTH: "30",
      },
    );
    assert.deepEqual(DEFAULTS, snapshot);
    assert.equal(Object.isFrozen(DEFAULTS), true);
  });

  it("does not mutate the options object", () => {
    const options = { input: { path: "keep-me" }, redact: { blurStrength: 9 } };
    loadConfig(options, NO_ENV);
    assert.deepEqual(options, { input: { path: "keep-me" }, redact: { blurStrength: 9 } });
  });

  it("ignores unknown env vars", () => {
    const config = loadConfig(undefined, { SOMETHING_ELSE: "1", ALSO_UNKNOWN: "yes" });
    assert.deepEqual(config, DEFAULTS);
  });

  it("treats null options as no options", () => {
    const config = loadConfig(null, NO_ENV);
    assert.deepEqual(config, DEFAULTS);
  });
});

describe("loadConfig env overrides", () => {
  it("env values win over defaults", () => {
    const config = loadConfig(undefined, { [ENV_VARS.inputPath]: "session-42" });
    assert.equal(config.input.path, "session-42");
    assert.equal(config.input.glob, DEFAULTS.input.glob);
  });

  it("reads SHOW_MY_WORK_INPUT_GLOB", () => {
    const config = loadConfig(undefined, { [ENV_VARS.inputGlob]: "shots/**/*.png" });
    assert.equal(config.input.glob, "shots/**/*.png");
    assert.equal(config.input.path, DEFAULTS.input.path);
  });

  it("reads SHOW_MY_WORK_REDACT_PRESETS as a comma separated list", () => {
    const config = loadConfig(undefined, {
      [ENV_VARS.redactPresets]: "email, username ,secret,",
    });
    assert.deepEqual(config.redact.presets, ["email", "username", "secret"]);
  });

  it("reads SHOW_MY_WORK_REDACT_BLUR_STRENGTH as an integer", () => {
    const config = loadConfig(undefined, { [ENV_VARS.redactBlurStrength]: "7" });
    assert.equal(config.redact.blurStrength, 7);
    assert.equal(typeof config.redact.blurStrength, "number");
  });

  it("reads SHOW_MY_WORK_RENDER_TEMPLATE", () => {
    const config = loadConfig(undefined, { [ENV_VARS.renderTemplate]: "compact" });
    assert.equal(config.render.template, "compact");
  });

  it("reads SHOW_MY_WORK_RENDER_WIDTH as an integer", () => {
    const config = loadConfig(undefined, { [ENV_VARS.renderWidth]: "800" });
    assert.equal(config.render.width, 800);
  });

  it("reads SHOW_MY_WORK_PUBLISH_URL as a url target", () => {
    const config = loadConfig(undefined, {
      [ENV_VARS.publishUrl]: "https://proofs.example.com/hooks/visual",
    });
    assert.deepEqual(config.publish.targets, [
      { kind: "url", url: "https://proofs.example.com/hooks/visual" },
    ]);
  });

  it("accepts an http publish url, not just https", () => {
    const config = loadConfig(undefined, {
      [ENV_VARS.publishUrl]: "http://localhost:4000/proofs",
    });
    assert.deepEqual(config.publish.targets, [{ kind: "url", url: "http://localhost:4000/proofs" }]);
  });

  it("reads SHOW_MY_WORK_PUBLISH_DIR as an fs target", () => {
    const config = loadConfig(undefined, { [ENV_VARS.publishDir]: "out/proofs" });
    assert.deepEqual(config.publish.targets, [{ kind: "fs", dir: "out/proofs" }]);
  });

  it("prefers SHOW_MY_WORK_PUBLISH_URL over SHOW_MY_WORK_PUBLISH_DIR", () => {
    const config = loadConfig(undefined, {
      [ENV_VARS.publishUrl]: "https://proofs.example.com/hooks/visual",
      [ENV_VARS.publishDir]: "out/proofs",
    });
    assert.deepEqual(config.publish.targets, [
      { kind: "url", url: "https://proofs.example.com/hooks/visual" },
    ]);
  });

  it("treats empty or whitespace-only env values as unset", () => {
    const config = loadConfig(undefined, {
      [ENV_VARS.inputPath]: "   ",
      [ENV_VARS.redactBlurStrength]: "",
      [ENV_VARS.publishUrl]: "  ",
    });
    assert.deepEqual(config, DEFAULTS);
  });

  it("explicit options win over env values", () => {
    const config = loadConfig(
      { input: { path: "from-options" } },
      { [ENV_VARS.inputPath]: "from-env" },
    );
    assert.equal(config.input.path, "from-options");
  });

  it("reads process.env when no env is passed", () => {
    const key = ENV_VARS.inputPath;
    const saved = process.env[key];
    process.env[key] = "from-process-env";
    try {
      assert.equal(loadConfig().input.path, "from-process-env");
    } finally {
      if (saved === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved;
      }
    }
  });
});

describe("loadConfig merging", () => {
  it("deep merges sections so untouched fields keep their defaults", () => {
    const config = loadConfig({ render: { width: 800 } }, NO_ENV);
    assert.equal(config.render.width, 800);
    assert.equal(config.render.template, DEFAULTS.render.template);
    assert.deepEqual(config.input, DEFAULTS.input);
  });

  it("replaces arrays instead of merging them", () => {
    const config = loadConfig(
      { publish: { targets: [{ kind: "url", url: "https://proofs.example.com/hook" }] } },
      NO_ENV,
    );
    assert.deepEqual(config.publish.targets, [
      { kind: "url", url: "https://proofs.example.com/hook" },
    ]);
  });

  it("keeps defaults for options keys set to undefined", () => {
    const config = loadConfig({ input: { path: undefined }, redact: undefined }, NO_ENV);
    assert.deepEqual(config, DEFAULTS);
  });

  it("merges defaults, env and options with the documented precedence", () => {
    const config = loadConfig(
      { redact: { regions: [{ pattern: "sk-\\w+", label: "api key" }] } },
      {
        [ENV_VARS.inputPath]: "captures",
        [ENV_VARS.redactPresets]: "email, username, secret",
        [ENV_VARS.redactBlurStrength]: "20",
        [ENV_VARS.publishUrl]: "https://proofs.example.com/hooks/visual",
      },
    );
    assert.equal(config.input.path, "captures");
    assert.equal(config.input.glob, DEFAULTS.input.glob);
    assert.deepEqual(config.redact.presets, ["email", "username", "secret"]);
    assert.equal(config.redact.blurStrength, 20);
    assert.deepEqual(config.redact.regions, [{ pattern: "sk-\\w+", label: "api key" }]);
    assert.equal(config.render.template, "default");
    assert.equal(config.render.width, 1280);
    assert.deepEqual(config.publish.targets, [
      { kind: "url", url: "https://proofs.example.com/hooks/visual" },
    ]);
  });
});

describe("loadConfig env parsing errors", () => {
  const cases = [
    [
      "a non-numeric blur strength",
      { [ENV_VARS.redactBlurStrength]: "strong" },
      "redact.blurStrength",
      ["must be an integer between 1 and 50"],
    ],
    [
      "a fractional blur strength",
      { [ENV_VARS.redactBlurStrength]: "12.5" },
      "redact.blurStrength",
      ["must be an integer between 1 and 50"],
    ],
    [
      "a too small blur strength",
      { [ENV_VARS.redactBlurStrength]: "0" },
      "redact.blurStrength",
      ["must be an integer between 1 and 50"],
    ],
    [
      "a too large blur strength",
      { [ENV_VARS.redactBlurStrength]: "51" },
      "redact.blurStrength",
      ["must be an integer between 1 and 50"],
    ],
    [
      "a non-numeric render width",
      { [ENV_VARS.renderWidth]: "wide" },
      "render.width",
      ["must be an integer >= 1"],
    ],
    [
      "a zero render width",
      { [ENV_VARS.renderWidth]: "0" },
      "render.width",
      ["must be an integer >= 1"],
    ],
    [
      "a malformed publish url",
      { [ENV_VARS.publishUrl]: "not-a-url" },
      "publish.targets[0].url",
      ["must be a valid http(s) URL"],
    ],
    [
      "a non-http publish url",
      { [ENV_VARS.publishUrl]: "ftp://example.com/proofs" },
      "publish.targets[0].url",
      ["must be a valid http(s) URL"],
    ],
  ];

  for (const [description, env, field, fragments] of cases) {
    it(`throws a ConfigError naming the field for ${description}`, () => {
      const envVar = Object.keys(env)[0];
      assertConfigError(() => loadConfig(undefined, env), field, {
        envVar,
        messageIncludes: [...fragments, `(from env ${envVar})`],
      });
    });
  }
});

describe("loadConfig option validation", () => {
  it("throws when options is not an object", () => {
    assertConfigError(() => loadConfig("nope", NO_ENV), "options", ["must be an object"]);
    assertConfigError(() => loadConfig(["nope"], NO_ENV), "options", ["must be an object", "got array"]);
  });

  const cases = [
    ["an empty input.path", { input: { path: "" } }, "input.path", ["must be a non-empty string"]],
    ["a non-string input.path", { input: { path: 42 } }, "input.path", ["must be a non-empty string"]],
    ["a null input.path", { input: { path: null } }, "input.path", ["got null"]],
    ["an object input.path", { input: { path: { deep: true } } }, "input.path", ["got object"]],
    ["a whitespace input.glob", { input: { glob: " " } }, "input.glob", ["must be a non-empty string"]],
    ["a non-object input section", { input: [] }, "input", ["must be an object", "got array"]],
    ["an unknown top-level field", { inputt: {} }, "inputt", ["unknown field"]],
    [
      "an unknown field inside input",
      { input: { pathh: "x" } },
      "input.pathh",
      ["unknown field", "expected one of: path, glob"],
    ],
    [
      "an unknown field inside redact",
      { redact: { preset: [] } },
      "redact.preset",
      ["unknown field"],
    ],
    ["a non-array redact.presets", { redact: { presets: "email" } }, "redact.presets", ["must be an array"]],
    [
      "a non-string redact.presets entry",
      { redact: { presets: ["email", 42] } },
      "redact.presets[1]",
      ["must be a non-empty string"],
    ],
    [
      "an empty redact.presets entry",
      { redact: { presets: ["  "] } },
      "redact.presets[0]",
      ["must be a non-empty string"],
    ],
    ["a non-array redact.regions", { redact: { regions: {} } }, "redact.regions", ["must be an array"]],
    ["a non-object redact region", { redact: { regions: [42] } }, "redact.regions[0]", ["must be an object"]],
    [
      "a region without a pattern",
      { redact: { regions: [{}] } },
      "redact.regions[0].pattern",
      ["must be a non-empty string"],
    ],
    [
      "a region with a non-string label",
      { redact: { regions: [{ pattern: "sk-", label: 7 }] } },
      "redact.regions[0].label",
      ["must be a string"],
    ],
    [
      "a region with an unknown field",
      { redact: { regions: [{ pattern: "sk-", extra: true }] } },
      "redact.regions[0].extra",
      ["unknown field"],
    ],
    [
      "a non-integer blur strength",
      { redact: { blurStrength: "12" } },
      "redact.blurStrength",
      ["must be an integer between 1 and 50"],
    ],
    [
      "a fractional blur strength",
      { redact: { blurStrength: 12.5 } },
      "redact.blurStrength",
      ["must be an integer between 1 and 50", "got 12.5"],
    ],
    [
      "a too small blur strength",
      { redact: { blurStrength: 0 } },
      "redact.blurStrength",
      ["must be an integer between 1 and 50"],
    ],
    [
      "a too large blur strength",
      { redact: { blurStrength: 51 } },
      "redact.blurStrength",
      ["must be an integer between 1 and 50"],
    ],
    ["an empty render.template", { render: { template: "" } }, "render.template", ["must be a non-empty string"]],
    [
      "a fractional render.width",
      { render: { width: 800.5 } },
      "render.width",
      ["must be an integer >= 1"],
    ],
    ["a zero render.width", { render: { width: 0 } }, "render.width", ["must be an integer >= 1"]],
    ["an empty publish.targets", { publish: { targets: [] } }, "publish.targets", ["must be a non-empty array"]],
    [
      "a non-array publish.targets",
      { publish: { targets: "nope" } },
      "publish.targets",
      ["must be a non-empty array"],
    ],
    [
      "a non-object publish target",
      { publish: { targets: [42] } },
      "publish.targets[0]",
      ["must be an object"],
    ],
    [
      "a publish target without a kind",
      { publish: { targets: [{}] } },
      "publish.targets[0].kind",
      ["must be one of: fs, url"],
    ],
    [
      "a publish target with an unknown kind",
      { publish: { targets: [{ kind: "s3" }] } },
      "publish.targets[0].kind",
      ["must be one of: fs, url"],
    ],
    [
      "an fs target without a dir",
      { publish: { targets: [{ kind: "fs" }] } },
      "publish.targets[0].dir",
      ["must be a non-empty string"],
    ],
    [
      "an fs target with a whitespace dir",
      { publish: { targets: [{ kind: "fs", dir: "  " }] } },
      "publish.targets[0].dir",
      ["must be a non-empty string"],
    ],
    [
      "an fs target with an unknown field",
      { publish: { targets: [{ kind: "fs", dir: "x", mode: 0o644 }] } },
      "publish.targets[0].mode",
      ["unknown field"],
    ],
    [
      "a url target without a url",
      { publish: { targets: [{ kind: "url" }] } },
      "publish.targets[0].url",
      ["must be a valid http(s) URL"],
    ],
    [
      "a url target with a malformed url",
      { publish: { targets: [{ kind: "url", url: "not-a-url" }] } },
      "publish.targets[0].url",
      ["must be a valid http(s) URL"],
    ],
    [
      "a url target with a non-http url",
      { publish: { targets: [{ kind: "url", url: "ftp://example.com/p" }] } },
      "publish.targets[0].url",
      ["must be a valid http(s) URL"],
    ],
    [
      "a url target with an unknown field",
      { publish: { targets: [{ kind: "url", url: "https://x.example.com", headers: {} }] } },
      "publish.targets[0].headers",
      ["unknown field"],
    ],
  ];

  for (const [description, options, field, fragments] of cases) {
    it(`throws a ConfigError naming the field for ${description}`, () => {
      assertConfigError(() => loadConfig(options, NO_ENV), field, { messageIncludes: fragments });
    });
  }

  it("accepts every valid shape end to end", () => {
    const config = loadConfig(
      {
        input: { path: "captures", glob: "**/*.png" },
        redact: {
          presets: ["email"],
          regions: [{ pattern: "sk-\\w+" }, { pattern: "\\d{3}-\\d{4}", label: "phone" }],
          blurStrength: 25,
        },
        render: { template: "annotated", width: 1920 },
        publish: {
          targets: [
            { kind: "fs", dir: "out/proofs" },
            { kind: "url", url: "http://localhost:4000/proofs" },
          ],
        },
      },
      NO_ENV,
    );
    assert.deepEqual(config, {
      input: { path: "captures", glob: "**/*.png" },
      redact: {
        presets: ["email"],
        regions: [{ pattern: "sk-\\w+" }, { pattern: "\\d{3}-\\d{4}", label: "phone" }],
        blurStrength: 25,
      },
      render: { template: "annotated", width: 1920 },
      publish: {
        targets: [
          { kind: "fs", dir: "out/proofs" },
          { kind: "url", url: "http://localhost:4000/proofs" },
        ],
      },
    });
  });
});

describe("validateConfig", () => {
  it("accepts a valid config and returns it", () => {
    const config = loadConfig(undefined, NO_ENV);
    assert.equal(validateConfig(config), config);
  });

  it("accepts DEFAULTS directly", () => {
    assert.equal(validateConfig(DEFAULTS), DEFAULTS);
  });

  it("rejects a non-object config", () => {
    assertConfigError(() => validateConfig(null), "config", ["must be an object"]);
  });

  it("rejects a missing section with the section name", () => {
    assertConfigError(() => validateConfig({}), "input", ["must be an object"]);
  });

  it("rejects a missing later section with the section name", () => {
    const config = loadConfig(undefined, NO_ENV);
    const partial = { input: config.input, redact: config.redact, render: config.render };
    assertConfigError(() => validateConfig(partial), "publish", ["must be an object"]);
  });

  it("names the field when a required value is missing", () => {
    const config = loadConfig(undefined, NO_ENV);
    const broken = { ...config, input: { path: undefined, glob: config.input.glob } };
    assertConfigError(() => validateConfig(broken), "input.path", ["got undefined"]);
  });
});
