#!/usr/bin/env node
/**
 * Network diagnostic for the Gemini provider path. Prints the real Node error
 * chain (message, code, cause chain, stack head) with any API key redacted.
 * Uses a DUMMY key — this only tests DNS/TLS/HTTP reachability, never auth.
 */
import dns from 'node:dns/promises';
import { redact } from './_redact.mjs';

const HOST = 'generativelanguage.googleapis.com';
const DUMMY_KEY = 'AIzaDIAGNOSTIC-DUMMY-KEY-NOT-REAL-0000000000';

async function step(name, fn) {
  try {
    const result = await fn();
    console.log(`[ok]   ${name}:`, result);
  } catch (err) {
    console.log(`[fail] ${name}:`, redact(describeError(err)));
  }
}

function describeError(err, depth = 0) {
  if (!err || depth > 4) return undefined;
  const out = {
    name: err.name,
    message: err.message,
    ...(err.code ? { code: err.code } : {}),
    ...(err.errno !== undefined ? { errno: err.errno } : {}),
    ...(err.syscall ? { syscall: err.syscall } : {}),
    ...(err.address ? { address: err.address } : {}),
    ...(err.port ? { port: err.port } : {}),
    ...(err.status ? { httpStatus: err.status } : {}),
    ...(err.cause ? { cause: describeError(err.cause, depth + 1) } : {}),
    ...(err.stack ? { stackHead: err.stack.split('\n').slice(0, 3).join(' | ') } : {}),
  };
  return out;
}

console.log('node:', process.version);
console.log('proxy env:', {
  HTTP_PROXY: process.env.HTTP_PROXY || '(unset)',
  HTTPS_PROXY: process.env.HTTPS_PROXY || '(unset)',
  ALL_PROXY: process.env.ALL_PROXY || '(unset)',
  NO_PROXY: process.env.NO_PROXY || '(unset)',
});

await step(`dns.lookup(${HOST})`, () => dns.lookup(HOST, { all: true }));

await step('node fetch https (no SDK)', async () => {
  const res = await fetch(`https://${HOST}/v1beta/models`, {
    headers: { 'x-goog-api-key': DUMMY_KEY },
    signal: AbortSignal.timeout(15000),
  });
  const body = await res.text();
  return { status: res.status, bodyHead: body.slice(0, 120) };
});

await step('@google/genai SDK call (dummy key)', async () => {
  const { GoogleGenAI } = await import('@google/genai');
  const ai = new GoogleGenAI({ apiKey: DUMMY_KEY });
  const res = await ai.models.generateContent({
    model: 'gemini-3.8-flash',
    contents: 'Reply with exactly: OK',
    config: { maxOutputTokens: 16, abortSignal: AbortSignal.timeout(20000) },
  });
  return { text: res.text };
});

console.log('done.');
//
