import { chatCompletion } from '../ai/provider.js';
import { resolveAiConfig } from '../ai/config.js';
import { resolveVisionCapability, scrubSecrets } from '../ai/capabilities.js';
import { computeImageHash, classifyImageVisualType } from './triage.js';
import { optimizeImageForVision } from './optimizer.js';
import { validateSemanticAnalysis } from './validator.js';
import { compileToMermaid } from './mermaidCompiler.js';
import { formatSemanticAnalysisToMarkdown } from './formatter.js';
import {
  computeContextFingerprint,
  getCachedVisionAnalysis,
  setCachedVisionAnalysis,
} from './cache.js';
import { VISION_SYSTEM_PROMPT, buildVisionPrompt } from './prompts.js';

export * from './schema.js';
export * from './validator.js';
export * from './triage.js';
export * from './optimizer.js';
export * from './mermaidCompiler.js';
export * from './formatter.js';
export * from './cache.js';
export * from './prompts.js';
export * from './orchestrator.js';

/**
 * Public Facade: Analyzes an educational image using the Core Vision Engine.
 *
 * Enforces:
 * - Explicit authorization gate (enableVisionProcessing === true)
 * - Provider vision capability verification
 * - Image optimization & dimension bounding
 * - Per-image semantic caching
 * - Strict schema and relational invariant validation
 * - Deterministic Mermaid compilation and Markdown generation
 * - Complete failure isolation (never crashes document processing)
 */
export async function analyzeImageWithVision({
  imageBuffer,
  mimeType = 'image/png',
  userId,
  documentId,
  slideNumber,
  pageNumber,
  heading = '',
  title = '',
  surroundingText = '',
  ocrTokens = [],
  enableVisionProcessing = false,
  cfg: explicitCfg = null,
  signal = null,
  timeoutMs = 60_000,
  bypassCache = false,
} = {}) {
  const startedAt = Date.now();

  // 1. Input Validation
  if (!imageBuffer || !Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0) {
    return {
      status: 'ERROR',
      error: 'Missing or invalid image buffer',
      diagnostics: { elapsedMs: Date.now() - startedAt },
    };
  }

  // 2. Explicit Authorization Gate
  if (!enableVisionProcessing) {
    return {
      status: 'DISABLED',
      reason: 'Vision processing is disabled by configuration (enableVisionProcessing: false)',
      diagnostics: { elapsedMs: Date.now() - startedAt },
    };
  }

  try {
    // 3. Resolve AI Provider Configuration
    const cfg = explicitCfg || (userId ? await resolveAiConfig(userId) : null);
    if (!cfg || (!cfg.apiKey && !cfg.isLocal)) {
      return {
        status: 'UNCONFIGURED',
        reason: 'AI provider is not configured or missing API credentials',
        diagnostics: { elapsedMs: Date.now() - startedAt },
      };
    }

    // 4. Verify Provider Vision Capability
    const capability = await resolveVisionCapability({
      provider: cfg.provider,
      model: cfg.model,
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      signal,
    });

    if (!capability || !capability.supported) {
      return {
        status: 'UNSUPPORTED_PROVIDER',
        reason: capability?.reason || `Configured model ${cfg.model} does not support image understanding`,
        diagnostics: {
          model: cfg.model,
          provider: cfg.provider,
          capabilityMode: capability?.mode,
          elapsedMs: Date.now() - startedAt,
        },
      };
    }

    // 5. Per-Image Semantic Cache Check
    const imageHash = computeImageHash(imageBuffer);
    const contextFingerprint = computeContextFingerprint({ heading, title, surroundingText });

    if (!bypassCache && userId) {
      const cached = await getCachedVisionAnalysis({
        userId,
        imageHash,
        contextFingerprint,
        modelId: cfg.model,
      });

      if (cached) {
        const mermaid = compileToMermaid(cached);
        const markdown = formatSemanticAnalysisToMarkdown(cached, { slideNumber, pageNumber, mermaidOverride: mermaid });

        return {
          status: 'COMPLETED',
          analysis: cached,
          mermaid,
          markdown,
          diagnostics: {
            model: cfg.model,
            provider: cfg.provider,
            processingUnits: 1,
            cacheHit: true,
            elapsedMs: Date.now() - startedAt,
          },
        };
      }
    }

    // 6. Adaptive Image Optimization
    const optimized = await optimizeImageForVision(imageBuffer);

    // 7. Visual Type Hinting & Prompt Construction
    const visualTypeHint = classifyImageVisualType({
      width: optimized.originalWidth,
      height: optimized.originalHeight,
      ocrText: ocrTokens.join(' '),
      heading,
    });

    const userPrompt = buildVisionPrompt({
      heading,
      title,
      ocrTokens,
      visualTypeHint,
    });

    // 8. Multimodal Inference
    const inferenceResponse = await chatCompletion({
      ...cfg,
      system: VISION_SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: userPrompt },
            { type: 'image', image: optimized.buffer, mimeType: optimized.mimeType },
          ],
        },
      ],
      json: true,
      timeoutMs,
      signal,
      meta: {
        feature: 'vision-analysis',
        userId,
        documentId,
      },
    });

    // 9. JSON Parsing & Extraction
    const rawText = inferenceResponse?.text ?? '';
    let parsedData = null;
    try {
      // Clean potential markdown wrapper ```json ... ```
      const cleaned = rawText
        .replace(/^```json\s*/i, '')
        .replace(/\s*```$/, '')
        .trim();
      parsedData = JSON.parse(cleaned);
    } catch (parseErr) {
      return {
        status: 'MALFORMED_OUTPUT',
        error: `Model returned unparseable output: ${parseErr.message}`,
        diagnostics: {
          model: cfg.model,
          provider: cfg.provider,
          elapsedMs: Date.now() - startedAt,
        },
      };
    }

    // 10. Semantic Validation
    const validation = validateSemanticAnalysis(parsedData);
    if (!validation.isValid) {
      return {
        status: 'VALIDATION_FAILED',
        errors: validation.errors,
        warnings: validation.warnings,
        diagnostics: {
          model: cfg.model,
          provider: cfg.provider,
          elapsedMs: Date.now() - startedAt,
        },
      };
    }

    const sanitizedAnalysis = validation.sanitizedAnalysis;

    // 11. Deterministic Mermaid Compilation & Markdown Formatting
    const mermaid = compileToMermaid(sanitizedAnalysis);
    const markdown = formatSemanticAnalysisToMarkdown(sanitizedAnalysis, {
      slideNumber,
      pageNumber,
      mermaidOverride: mermaid,
    });

    // 12. Persist to Semantic Cache (Asynchronous / Non-blocking)
    if (userId) {
      setCachedVisionAnalysis({
        userId,
        imageHash,
        contextFingerprint,
        modelId: cfg.model,
        analysis: sanitizedAnalysis,
      }).catch(() => {});
    }

    return {
      status: 'COMPLETED',
      analysis: sanitizedAnalysis,
      mermaid,
      markdown,
      warnings: validation.warnings,
      diagnostics: {
        model: cfg.model,
        provider: cfg.provider,
        processingUnits: 1,
        cacheHit: false,
        elapsedMs: Date.now() - startedAt,
      },
    };
  } catch (err) {
    return {
      status: 'ERROR',
      error: scrubSecrets(err?.message ?? 'Vision processing failure', explicitCfg?.apiKey),
      diagnostics: {
        elapsedMs: Date.now() - startedAt,
      },
    };
  }
}

//
