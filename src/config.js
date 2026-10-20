// Configuration for show-my-work: capture -> redact -> render -> publish.
// Precedence: defaults < environment < explicit options.

export class ConfigError extends Error {
  constructor(message, { field, envVar, cause } = {}) {
    super(message, { cause });
    this.name = 'ConfigError';
    this.code = 'ERR_SHOW_MY_WORK_CONFIG';
    this.field = field;
    this.envVar = envVar;
  }
}

export const ENV_VARS = Object.freeze({
  inputPath: 'SHOW_MY_WORK_INPUT_PATH',
  inputGlob: 'SHOW_MY_WORK_INPUT_GLOB',
  redactPresets: 'SHOW_MY_WORK_REDACT_PRESETS',
  redactBlurStrength: 'SHOW_MY_WORK_REDACT_BLUR_STRENGTH',
  renderTemplate: 'SHOW_MY_WORK_RENDER_TEMPLATE',
  renderWidth: 'SHOW_MY_WORK_RENDER_WIDTH',
  publishUrl: 'SHOW_MY_WORK_PUBLISH_URL',
  publishDir: 'SHOW_MY_WORK_PUBLISH_DIR',
});

export const DEFAULTS = deepFreeze({
  input: {
    path: 'screenshots',
    glob: '**/*.{png,jpg,jpeg}',
  },
  redact: {
    presets: ['email', 'token'],
    regions: [],
    blurStrength: 12,
  },
  render: {
    template: 'default',
    width: 1280,
  },
  publish: {
    targets: [{ kind: 'fs', dir: 'dist/proof' }],
  },
});

const SECTIONS = {
  input: ['path', 'glob'],
  redact: ['presets', 'regions', 'blurStrength'],
  render: ['template', 'width'],
  publish: ['targets'],
};

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function deepMerge(base, override) {
  const out = { ...base };
  for (const [key, val] of Object.entries(override || {})) {
    if (val === undefined) continue;
    out[key] = isPlainObject(val) && isPlainObject(base[key]) ? deepMerge(base[key], val) : val;
  }
  return out;
}

function nonEmptyString(value, field, extra = '') {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConfigError(`${field} must be a non-empty string (got ${typeOf(value)}${extra})`, { field });
  }
}

// --- validation -----------------------------------------------------------

function validateInput(input) {
  if (!isPlainObject(input)) {
    throw new ConfigError(`input must be an object (got ${typeOf(input)})`, { field: 'input' });
  }
  rejectUnknownFields(input, SECTIONS.input, 'input');
  nonEmptyString(input.path, 'input.path');
  nonEmptyString(input.glob, 'input.glob');
}

function validateRedact(redact) {
  if (!isPlainObject(redact)) {
    throw new ConfigError(`redact must be an object (got ${typeOf(redact)})`, { field: 'redact' });
  }
  rejectUnknownFields(redact, SECTIONS.redact, 'redact');

  if (!Array.isArray(redact.presets)) {
    throw new ConfigError(`redact.presets must be an array (got ${typeOf(redact.presets)})`, { field: 'redact.presets' });
  }
  redact.presets.forEach((preset, i) => nonEmptyString(preset, `redact.presets[${i}]`));

  if (!Array.isArray(redact.regions)) {
    throw new ConfigError(`redact.regions must be an array (got ${typeOf(redact.regions)})`, { field: 'redact.regions' });
  }
  redact.regions.forEach((region, i) => {
    const field = `redact.regions[${i}]`;
    if (!isPlainObject(region)) {
      throw new ConfigError(`${field} must be an object (got ${typeOf(region)})`, { field });
    }
    rejectUnknownFields(region, ['pattern', 'label'], field);
    nonEmptyString(region.pattern, `${field}.pattern`);
    if (region.label !== undefined && typeof region.label !== 'string') {
      throw new ConfigError(`${field}.label must be a string (got ${typeOf(region.label)})`, { field: `${field}.label` });
    }
  });

  const blur = redact.blurStrength;
  if (!Number.isInteger(blur) || blur < 1 || blur > 50) {
    throw new ConfigError(
      `redact.blurStrength must be an integer between 1 and 50 (got ${blur})`,
      { field: 'redact.blurStrength' },
    );
  }
}

function validateRender(render) {
  if (!isPlainObject(render)) {
    throw new ConfigError(`render must be an object (got ${typeOf(render)})`, { field: 'render' });
  }
  rejectUnknownFields(render, SECTIONS.render, 'render');
  nonEmptyString(render.template, 'render.template');
  if (!Number.isInteger(render.width) || render.width < 1) {
    throw new ConfigError(`render.width must be an integer >= 1 (got ${render.width})`, { field: 'render.width' });
  }
}

function validateTarget(target, i, envVar) {
  const field = `publish.targets[${i}]`;
  const from = envVar ? ` (from env ${envVar})` : '';
  if (!isPlainObject(target)) {
    throw new ConfigError(`${field} must be an object (got ${typeOf(target)})`, { field, envVar });
  }
  if (target.kind === 'fs') {
    rejectUnknownFields(target, ['kind', 'dir'], field);
    if (typeof target.dir !== 'string' || target.dir.trim() === '') {
      throw new ConfigError(`${field}.dir must be a non-empty string (got ${typeOf(target.dir)})`, { field: `${field}.dir`, envVar });
    }
    return;
  }
  if (target.kind === 'url') {
    rejectUnknownFields(target, ['kind', 'url'], field);
    if (typeof target.url !== 'string' || !/^https?:\/\/\S+$/.test(target.url)) {
      throw new ConfigError(`${field}.url must be a valid http(s) URL${from}`, { field: `${field}.url`, envVar });
    }
    return;
  }
  throw new ConfigError(`${field}.kind must be one of: fs, url (got ${JSON.stringify(target.kind)})`, {
    field: `${field}.kind`,
    envVar,
  });
}

function validatePublish(publish) {
  if (!isPlainObject(publish)) {
    throw new ConfigError(`publish must be an object (got ${typeOf(publish)})`, { field: 'publish' });
  }
  rejectUnknownFields(publish, SECTIONS.publish, 'publish');
  const { targets } = publish;
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new ConfigError(`publish.targets must be a non-empty array (got ${typeOf(targets)})`, { field: 'publish.targets' });
  }
  targets.forEach((target, i) => validateTarget(target, i));
}

function rejectUnknownFields(obj, allowed, field) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      const prefix = field ? `${field}.` : '';
      throw new ConfigError(
        `${prefix}${key} is an unknown field (expected one of: ${allowed.join(', ')})`,
        { field: `${prefix}${key}` },
      );
    }
  }
}

export function validateConfig(config) {
  if (!isPlainObject(config)) {
    throw new ConfigError(`config must be an object (got ${typeOf(config)})`, { field: 'config' });
  }
  rejectUnknownFields(config, Object.keys(SECTIONS), '');
  validateInput(config.input);
  validateRedact(config.redact);
  validateRender(config.render);
  validatePublish(config.publish);
  return config;
}

// --- loading --------------------------------------------------------------

function envValue(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  return value === '' ? undefined : value;
}

function parseIntEnv(raw, envVar, field, message) {
  const value = envValue(raw);
  if (value === undefined) return undefined;
  if (!/^-?\d+$/.test(value) || !Number.isInteger(Number(value))) {
    throw new ConfigError(`${field} ${message} (from env ${envVar}) (got "${value}")`, { field, envVar });
  }
  return Number(value);
}

export function loadConfig(options, env = process.env) {
  if (options === null || options === undefined) options = {};
  if (!isPlainObject(options)) {
    throw new ConfigError(`options must be an object (got ${typeOf(options)})`, { field: 'options' });
  }

  const envOverrides = {};

  const inputPath = envValue(env[ENV_VARS.inputPath]);
  if (inputPath !== undefined) {
    envOverrides.input = { ...envOverrides.input, path: inputPath };
  }
  const inputGlob = envValue(env[ENV_VARS.inputGlob]);
  if (inputGlob !== undefined) {
    envOverrides.input = { ...envOverrides.input, glob: inputGlob };
  }

  const presets = envValue(env[ENV_VARS.redactPresets]);
  if (presets !== undefined) {
    envOverrides.redact = {
      ...envOverrides.redact,
      presets: presets.split(',').map((s) => s.trim()).filter(Boolean),
    };
  }
  const blur = parseIntEnv(env[ENV_VARS.redactBlurStrength], ENV_VARS.redactBlurStrength, 'redact.blurStrength', 'must be an integer between 1 and 50');
  if (blur !== undefined) {
    envOverrides.redact = { ...envOverrides.redact, blurStrength: blur };
  }
  if (blur !== undefined && (blur < 1 || blur > 50)) {
    throw new ConfigError(
      `redact.blurStrength must be an integer between 1 and 50 (got ${blur}) (from env ${ENV_VARS.redactBlurStrength})`,
      { field: 'redact.blurStrength', envVar: ENV_VARS.redactBlurStrength },
    );
  }

  const template = envValue(env[ENV_VARS.renderTemplate]);
  if (template !== undefined) {
    envOverrides.render = { ...envOverrides.render, template };
  }
  const width = parseIntEnv(env[ENV_VARS.renderWidth], ENV_VARS.renderWidth, 'render.width', 'must be an integer >= 1');
  if (width !== undefined) {
    envOverrides.render = { ...envOverrides.render, width };
    if (width < 1) {
      throw new ConfigError(
        `render.width must be an integer >= 1 (got ${width}) (from env ${ENV_VARS.renderWidth})`,
        { field: 'render.width', envVar: ENV_VARS.renderWidth },
      );
    }
  }

  const publishUrl = envValue(env[ENV_VARS.publishUrl]);
  const publishDir = envValue(env[ENV_VARS.publishDir]);
  if (publishUrl !== undefined) {
    envOverrides.publish = { targets: [{ kind: 'url', url: publishUrl }] };
  } else if (publishDir !== undefined) {
    envOverrides.publish = { targets: [{ kind: 'fs', dir: publishDir }] };
  }

  const merged = deepMerge(DEFAULTS, deepMerge(envOverrides, options));

  // Validate env-sourced targets with env context before the general pass so
  // the error names the variable the bad value came from.
  const envTarget = envOverrides.publish?.targets?.[0];
  if (envTarget) validateTarget(envTarget, 0, publishUrl !== undefined ? ENV_VARS.publishUrl : ENV_VARS.publishDir);

  validateConfig(merged);
  return deepFreeze(merged);
}

export default { ConfigError, DEFAULTS, ENV_VARS, loadConfig, validateConfig };
