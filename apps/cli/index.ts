#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { createDefaultConfig } from '../../packages/core/config/index.ts';
import { formatDiagnostic } from '../../packages/core/diagnostics/index.ts';
import { defaultPipeline } from '../../packages/core/pipeline/index.ts';
import type { LanguageTarget, PresetName, ZeroLuaConfig } from '../../packages/core/types.ts';

const VERSION = '0.2.0';

function printHelp(): void {
  console.log(`ZeroLua CLI v${VERSION} — Modular Lua 5.1 & Luau Transformation Framework

Usage:
  zerolua --help
  zerolua --version
  zerolua transform <input> [--output <file>] [--target lua51|luau] [--preset none|weak|basic|balanced|medium|strong|ultra|zartha|fusion|luraph|custom] [--config <file>]
  zerolua validate <input> [--target lua51|luau] [--strict]
  zerolua config init [--target lua51|luau] [--preset none|weak|basic|balanced|medium|strong|ultra|zartha|fusion|luraph] [--output <file>]

Examples:
  zerolua transform script.lua --output script.min.lua --target lua51
  zerolua transform module.luau --target luau --preset ultra
  zerolua validate script.lua --target lua51
  zerolua config init --target luau --preset ultra
`);
}

function resolveSafePath(filePath: string): string {
  return path.resolve(process.cwd(), filePath);
}

function inferTarget(filePath: string): LanguageTarget {
  return filePath.toLowerCase().endsWith('.luau') ? 'luau' : 'lua51';
}

function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else if (arg === '-o' && args[i + 1]) {
      flags['output'] = args[++i];
    } else if (arg === '-t' && args[i + 1]) {
      flags['target'] = args[++i];
    } else if (arg === '-h') {
      flags['help'] = true;
    } else if (arg === '-v') {
      flags['version'] = true;
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    printHelp();
    process.exit(0);
  }

  if (argv.includes('--version') || argv.includes('-v')) {
    console.log(`zerolua v${VERSION}`);
    process.exit(0);
  }

  const command = argv[0];
  const { positional, flags } = parseFlags(argv.slice(1));

  if (command === 'config' && positional[0] === 'init') {
    const target = (flags['target'] === 'luau' ? 'luau' : 'lua51') as LanguageTarget;
    const preset = (
      typeof flags['preset'] === 'string' &&
      ['none', 'weak', 'basic', 'balanced', 'medium', 'strong', 'ultra', 'zartha', 'fusion', 'luraph'].includes(
        flags['preset'],
      )
        ? flags['preset']
        : 'medium'
    ) as PresetName;
    const outPath = resolveSafePath(
      typeof flags['output'] === 'string' ? flags['output'] : 'zerolua.config.json',
    );
    const config = createDefaultConfig(target, preset);
    fs.writeFileSync(outPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
    console.log(`Created ZeroLua configuration at ${path.relative(process.cwd(), outPath)}`);
    process.exit(0);
  }

  if (command === 'validate') {
    const inputArg = positional[0];
    if (!inputArg) {
      console.error('Error: Missing input file path for "validate".');
      process.exit(2);
    }
    const inputPath = resolveSafePath(inputArg);
    if (!fs.existsSync(inputPath)) {
      console.error(`Error: File not found: ${inputArg}`);
      process.exit(2);
    }
    const source = fs.readFileSync(inputPath, 'utf8');
    const target = (typeof flags['target'] === 'string' ? flags['target'] : inferTarget(inputArg)) as LanguageTarget;
    const strict = flags['strict'] !== false;
    const res = await defaultPipeline.validate(source, target, strict);

    for (const d of res.diagnostics) {
      const fn = d.severity === 'error' ? console.error : console.log;
      fn(formatDiagnostic(d));
    }

    if (res.ok) {
      console.log(
        `Valid ${target} source (${res.astSummary?.statementCount ?? 0} statements${
          res.wasmSyntaxChecked ? ', verified in Lua WASM VM' : ''
        }).`,
      );
      process.exit(0);
    } else {
      process.exit(1);
    }
  }

  if (command === 'transform') {
    const inputArg = positional[0];
    if (!inputArg) {
      console.error('Error: Missing input file path for "transform".');
      process.exit(2);
    }
    const inputPath = resolveSafePath(inputArg);
    if (!fs.existsSync(inputPath)) {
      console.error(`Error: File not found: ${inputArg}`);
      process.exit(2);
    }
    const source = fs.readFileSync(inputPath, 'utf8');

    let fileConfig: Partial<ZeroLuaConfig> = {};
    if (typeof flags['config'] === 'string') {
      const cfgPath = resolveSafePath(flags['config']);
      if (!fs.existsSync(cfgPath)) {
        console.error(`Error: Config file not found: ${flags['config']}`);
        process.exit(2);
      }
      fileConfig = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Partial<ZeroLuaConfig>;
    }

    const target = (typeof flags['target'] === 'string'
      ? flags['target']
      : fileConfig.target ?? inferTarget(inputArg)) as LanguageTarget;

    const preset = (typeof flags['preset'] === 'string'
      ? flags['preset']
      : fileConfig.preset ?? 'balanced') as PresetName;

    const res = await defaultPipeline.transform(source, {
      ...fileConfig,
      target,
      preset,
    });

    for (const d of res.diagnostics) {
      const fn = d.severity === 'error' ? console.error : console.log;
      fn(formatDiagnostic(d));
    }

    if (!res.ok) {
      process.exit(1);
    }

    if (typeof flags['output'] === 'string') {
      const outPath = resolveSafePath(flags['output']);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, res.output, 'utf8');
      console.log(
        `Transformed ${inputArg} -> ${flags['output']} (${res.metrics.inputBytes}B -> ${res.metrics.outputBytes}B in ${res.metrics.durationMs}ms)`,
      );
    } else {
      process.stdout.write(res.output + '\n');
    }
    process.exit(0);
  }

  console.error(`Unknown command: "${command}". Run "zerolua --help" for usage.`);
  process.exit(2);
}

main().catch((err) => {
  console.error('ZeroLua CLI error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
