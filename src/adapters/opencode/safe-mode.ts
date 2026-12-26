import { readdirSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse, type ParseError } from 'jsonc-parser';
import { agentEnvironment } from '../kit/command.js';
import type { AgentAdapterOptions, AgentSafeMode } from '../types.js';
import { OpenCodeAdapter } from './adapter.js';

type Config = Record<string, unknown>;

/** The models to answer with and what the agent has to ask about; everything else a configuration says is left out. */
const KEPT_SETTINGS = ['permission', 'permissions', 'model', 'small_model', 'enabled_providers', 'disabled_providers'];
/** Written out per provider, by the files together. */
const PROVIDER_SETTINGS = ['providers', 'provider'];

function configDirectory(environment: NodeJS.ProcessEnv): string {
  return environment.OPENCODE_CONFIG_DIR || join(environment.XDG_CONFIG_HOME || join(environment.HOME ?? homedir(), '.config'), 'opencode');
}

/** What people wrote for every project, in the order OpenCode reads it. */
function userConfigTexts(env: NodeJS.ProcessEnv): string[] {
  const directory = configDirectory(env);
  const files = [
    ...['config.json', 'opencode.json', 'opencode.jsonc'].map((name) => join(directory, name)),
    ...(env.OPENCODE_CONFIG ? [env.OPENCODE_CONFIG] : []),
  ];
  return files.flatMap((file) => {
    try {
      return [readFileSync(file, 'utf8')];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  });
}

/** OpenCode allows comments and trailing commas in its configuration. */
function parseConfig(text: string): Config {
  const errors: ParseError[] = [];
  const config = parse(text, errors, { allowTrailingComma: true }) as Config;
  if (errors.length > 0) throw new Error('unreadable');
  return config;
}

function keptSettings(configs: readonly Config[]): Config {
  const kept: Config = {};
  for (const config of configs) {
    for (const key of KEPT_SETTINGS) if (config[key] !== undefined) kept[key] = config[key];
    for (const key of PROVIDER_SETTINGS) {
      if (config[key] !== undefined) kept[key] = { ...kept[key] as Config | undefined, ...config[key] as Config };
    }
  }
  return kept;
}

/** The name of a plugin without its options, which may hold keys. */
function pluginName(entry: unknown): string {
  const [name] = Array.isArray(entry) ? entry as unknown[] : [entry];
  return typeof name === 'object' && name !== null
    ? String((name as Config).package ?? (name as Config).name)
    : String(name);
}

/**
 * OpenCode with an empty configuration directory, so without the plugins, agents and commands installed there or
 * in a project. The services and models people set up come along, for repairing needs a model too.
 */
export function safeMode(options: AgentAdapterOptions): AgentSafeMode {
  return {
    async start() {
      const { OPENCODE_CONFIG: _config, ...env } = agentEnvironment();
      const empty = join(options.stateDir, 'safe-mode');
      await mkdir(empty, { recursive: true });
      let config: Config = {};
      let note: { zh: string; en: string } | undefined;
      try {
        config = keptSettings(userConfigTexts(process.env).map(parseConfig));
      } catch {
        note = {
          zh: 'OpenCode 的配置文件读不了，这次没有带上其中的模型服务商',
          en: 'the configuration of OpenCode is unreadable, so the providers in it were left out',
        };
      }
      const adapter = new OpenCodeAdapter(options, {
        env: { ...env, OPENCODE_CONFIG_DIR: empty, OPENCODE_CONFIG_PROJECT_DISABLE: '1' },
        config,
      });
      try {
        if ((await adapter.listModels()).providers.every(({ models }) => models.length === 0)) throw new Error('no model service is connected');
      } catch (error) {
        await adapter.dispose();
        throw error;
      }
      return { adapter, ...(note === undefined ? {} : { note }) };
    },
    async extensions() {
      const configured = userConfigTexts(process.env).map(parseConfig)
        .flatMap(({ plugin, plugins }) => [plugin, plugins].flat().filter((entry) => entry !== undefined).map(pluginName));
      const dropped = ['plugin', 'plugins'].flatMap((name) => {
        const directory = join(configDirectory(process.env), name);
        try {
          return readdirSync(directory).map((file) => join(directory, file));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
          throw error;
        }
      });
      return [...configured, ...dropped];
    },
  };
}

/** Where OpenCode finds its files, and the keys it takes from the environment. */
export function serviceEnv(env: NodeJS.ProcessEnv): string[] {
  const referenced = userConfigTexts(env).flatMap((text) => [...text.matchAll(/\{env:([^}]+)\}/gu)].map(([, name]) => name!));
  return [
    'OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR',
    'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME',
    ...Object.keys(env).filter((key) => key.endsWith('_API_KEY')),
    ...referenced,
  ];
}
