import crypto from 'crypto';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { executeLua51Sandbox, probeWasmLuaVm } from './packages/adapters/wasmBridge.ts';
import { PRESET_DEFINITIONS } from './packages/core/config/index.ts';
import { defaultPipeline } from './packages/core/pipeline/index.ts';
import type { EngineStatus, LanguageTarget, ZeroLuaConfig } from './packages/core/types.ts';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const STARTED_AT = Date.now();
const ZEROLUA_VERSION = '0.2.0';
const MAX_SOURCE_CHARS = 250_000;
const MAX_EXECUTE_CHARS = 500_000;

function timingSafeMatch(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function requireApiAuth(req: Request, res: Response, next: NextFunction): void {
  const configuredKey = (process.env.ZEROLUA_API_KEY ?? '').trim();
  if (!configuredKey) {
    next();
    return;
  }

  const authHeader = req.header('authorization') ?? '';
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const headerKey = (req.header('x-api-key') ?? '').trim();
  const token = bearerToken || headerKey;

  if (!token || !timingSafeMatch(token, configuredKey)) {
    res.status(401).json({
      ok: false,
      error: 'Unauthorized: valid Authorization Bearer token or X-API-Key header required.',
    });
    return;
  }
  next();
}

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '768kb' }));

  // Public API CORS only when unauthenticated; authenticated endpoints disallow wildcard CORS
  app.use('/api/v1', (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');

    const configuredKey = (process.env.ZEROLUA_API_KEY ?? '').trim();
    if (!configuredKey) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    } else if (req.headers.origin && req.headers.host && req.headers.origin.endsWith(req.headers.host)) {
      res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // 1. Engine Status (Public status link & external monitoring probe)
  app.get('/api/v1/status', async (_req, res) => {
    const wasmVm = await probeWasmLuaVm();
    const configuredKey = (process.env.ZEROLUA_API_KEY ?? '').trim();
    const plugins = defaultPipeline.registry.list().map((p) => ({
      id: p.id,
      name: p.name,
      priority: p.priority,
      supportedTargets: p.supportedTargets,
      description: p.description,
    }));

    const payload: EngineStatus = {
      service: 'ZeroLua Transformation Engine',
      version: ZEROLUA_VERSION,
      status: wasmVm.ready ? 'operational' : 'degraded',
      uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
      targets: ['lua51', 'luau'],
      wasmVm,
      registeredTransforms: plugins,
      presets: ['none', 'weak', 'basic', 'balanced', 'medium', 'strong', 'ultra', 'zartha', 'fusion', 'luraph', 'custom'],
      authRequired: configuredKey.length > 0,
      endpoints: [
        { method: 'GET', path: '/api/v1/status', auth: false, description: 'Live engine & WASM Lua VM health status' },
        { method: 'GET', path: '/api/v1/presets', auth: false, description: 'Available transformation presets and pass defaults' },
        { method: 'POST', path: '/api/v1/validate', auth: configuredKey.length > 0, description: 'Syntax and AST validation for Lua 5.1 or Luau' },
        { method: 'POST', path: '/api/v1/transform', auth: configuredKey.length > 0, description: 'Execute transformation pipeline and round-trip verification' },
        { method: 'POST', path: '/api/v1/execute', auth: configuredKey.length > 0, description: 'Run Lua 5.1 snippet inside sandboxed WASM VM for output verification' },
      ],
    };

    res.json(payload);
  });

  // 2. Presets catalog
  app.get('/api/v1/presets', (_req, res) => {
    res.json({
      ok: true,
      presets: PRESET_DEFINITIONS,
    });
  });

  // 3. Syntax & AST validation
  app.post('/api/v1/validate', requireApiAuth, async (req, res) => {
    const body = req.body as { source?: unknown; target?: unknown; strict?: unknown };
    if (typeof body?.source !== 'string') {
      res.status(400).json({ ok: false, error: 'Request body must include string field "source".' });
      return;
    }
    if (body.source.length > MAX_SOURCE_CHARS) {
      res.status(413).json({ ok: false, error: `Source exceeds maximum length of ${MAX_SOURCE_CHARS} characters.` });
      return;
    }
    if (body.target !== undefined && body.target !== 'lua51' && body.target !== 'luau') {
      res.status(400).json({ ok: false, error: 'Field "target" must be "lua51" or "luau".' });
      return;
    }

    const target: LanguageTarget = body.target === 'luau' ? 'luau' : 'lua51';
    const strict = body.strict !== false;
    const result = await defaultPipeline.validate(body.source, target, strict);
    res.status(result.ok ? 200 : 422).json(result);
  });

  // 4. Transformation pipeline
  app.post('/api/v1/transform', requireApiAuth, async (req, res) => {
    const body = req.body as {
      source?: unknown;
      target?: unknown;
      preset?: unknown;
      config?: Partial<ZeroLuaConfig>;
      transforms?: Partial<ZeroLuaConfig['transforms']>;
      formatting?: Partial<ZeroLuaConfig['formatting']>;
      renaming?: Partial<ZeroLuaConfig['renaming']>;
      validation?: Partial<ZeroLuaConfig['validation']>;
    };

    if (typeof body?.source !== 'string') {
      res.status(400).json({ ok: false, error: 'Request body must include string field "source".' });
      return;
    }
    if (body.source.length > MAX_SOURCE_CHARS) {
      res.status(413).json({ ok: false, error: `Source exceeds maximum length of ${MAX_SOURCE_CHARS} characters.` });
      return;
    }

    const mergedConfig: Partial<ZeroLuaConfig> = {
      ...(body.config ?? {}),
    };
    if (body.target !== undefined) mergedConfig.target = body.target as LanguageTarget;
    if (body.preset !== undefined) mergedConfig.preset = body.preset as ZeroLuaConfig['preset'];
    if (body.transforms !== undefined) {
      mergedConfig.transforms = { ...(mergedConfig.transforms ?? {}), ...body.transforms } as ZeroLuaConfig['transforms'];
    }
    if (body.formatting !== undefined) {
      mergedConfig.formatting = { ...(mergedConfig.formatting ?? {}), ...body.formatting } as ZeroLuaConfig['formatting'];
    }
    if (body.renaming !== undefined) {
      mergedConfig.renaming = { ...(mergedConfig.renaming ?? {}), ...body.renaming } as ZeroLuaConfig['renaming'];
    }
    if (body.validation !== undefined) {
      mergedConfig.validation = { ...(mergedConfig.validation ?? {}), ...body.validation } as ZeroLuaConfig['validation'];
    }

    const result = await defaultPipeline.transform(body.source, mergedConfig);
    res.status(result.ok ? 200 : 422).json(result);
  });

  // 5. Sandboxed Lua 5.1 WASM Execution (for behavior-preservation verification)
  app.post('/api/v1/execute', requireApiAuth, async (req, res) => {
    const body = req.body as { source?: unknown; target?: unknown };
    if (typeof body?.source !== 'string') {
      res.status(400).json({ ok: false, error: 'Request body must include string field "source".' });
      return;
    }
    if (body.source.length > MAX_EXECUTE_CHARS) {
      res.status(413).json({ ok: false, error: `Source exceeds maximum length of ${MAX_EXECUTE_CHARS} characters.` });
      return;
    }
    if (body.target === 'luau') {
      res.status(400).json({
        ok: false,
        error: 'Sandboxed runtime execution currently supports Lua 5.1 only; Luau uses AST & syntax validation.',
      });
      return;
    }

    const execResult = await executeLua51Sandbox(body.source);
    res.status(execResult.ok ? 200 : 422).json(execResult);
  });

  // Vite dev middleware or static production build
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status =
      typeof err === 'object' && err !== null && 'status' in err && typeof (err as { status: unknown }).status === 'number'
        ? (err as { status: number }).status
        : 500;
    const isClientError = status >= 400 && status < 500;
    res.status(status).json({
      ok: false,
      error: isClientError ? 'Invalid request payload.' : 'Internal processing error.',
    });
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ZeroLua server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start ZeroLua server:', err);
  process.exit(1);
});
