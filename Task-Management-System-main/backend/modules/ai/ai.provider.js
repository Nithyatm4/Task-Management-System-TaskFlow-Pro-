'use strict';

/**
 * External provider adapter (OpenAI-compatible chat completions).
 *
 * Safety properties:
 *   - HTTPS/HTTP URL and model come only from validated server configuration;
 *   - API key is sent only in the Authorization header and is never logged;
 *   - total input characters, output tokens and accepted output characters are
 *     bounded; oversized/truncated provider responses are rejected;
 *   - failures throw safe ApiError instances whose message never contains
 *     provider bodies, prompts or credentials.
 */

const config = require('../../config');
const logger = require('../../config/logger');
const ApiError = require('../../utils/ApiError');

function isEnabled() {
  return Boolean(config.ai.enabled);
}

function safeTokenCount(value) {
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

async function completeChat({ system, user }) {
  if (!isEnabled()) {
    throw new ApiError(502, 'AI_PROVIDER_ERROR', 'No external AI provider is configured.');
  }
  if (typeof system !== 'string' || typeof user !== 'string') {
    throw new ApiError(500, 'AI_PROMPT_BUILD_FAILED', 'Unable to build the assistant request.');
  }

  const totalInputChars = system.length + user.length;
  if (totalInputChars > config.ai.maxInputChars) {
    throw new ApiError(
      422,
      'AI_INPUT_TOO_LARGE',
      `The AI request exceeds the configured input limit of ${config.ai.maxInputChars} characters. Shorten the description or focus and try again.`,
      { details: [{ field: 'input', message: `Input length ${totalInputChars} exceeds limit ${config.ai.maxInputChars}` }] }
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.ai.timeoutMs);
  const startedAt = Date.now();
  let response;
  let rawText;

  try {
    response = await fetch(`${config.ai.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.ai.apiKey}`,
      },
      body: JSON.stringify({
        model: config.ai.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: 0.2,
        max_tokens: config.ai.maxOutputTokens,
        response_format: { type: 'json_object' },
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      logger.warn('ai.provider.http_error', {
        status: response.status,
        kind: 'chat_completion',
        durationMs: Date.now() - startedAt,
      });
      throw new ApiError(502, 'AI_PROVIDER_ERROR', 'The AI provider request failed. Try again later.');
    }

    const maxRawResponseChars = Math.max(50_000, config.ai.maxOutputTokens * 24);
    rawText = await response.text();
    if (rawText.length > maxRawResponseChars) {
      logger.warn('ai.provider.response_too_large', {
        responseChars: rawText.length,
        limit: maxRawResponseChars,
      });
      throw new ApiError(502, 'AI_RESPONSE_TOO_LARGE', 'The AI provider returned an oversized response.');
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error?.name === 'AbortError' || controller.signal.aborted) {
      logger.warn('ai.provider.timeout', { timeoutMs: config.ai.timeoutMs });
      throw new ApiError(502, 'AI_PROVIDER_TIMEOUT', 'The AI provider did not respond in time. Try again later.');
    }
    logger.warn('ai.provider.network_error', {
      name: error?.name || 'Error',
      durationMs: Date.now() - startedAt,
    });
    throw new ApiError(502, 'AI_PROVIDER_ERROR', 'The AI provider could not be reached. Try again later.');
  } finally {
    clearTimeout(timeout);
  }

  let payload;
  try {
    payload = JSON.parse(rawText);
  } catch (_) {
    logger.warn('ai.provider.invalid_json');
    throw new ApiError(502, 'AI_INVALID_RESPONSE', 'The AI provider returned an invalid response.');
  }

  const choice = payload && Array.isArray(payload.choices) ? payload.choices[0] : null;
  let content = choice?.message?.content;
  if (Array.isArray(content)) {
    content = content
      .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
      .join('');
  }
  if (typeof content !== 'string' || !content.trim()) {
    logger.warn('ai.provider.empty_content');
    throw new ApiError(502, 'AI_INVALID_RESPONSE', 'The AI provider returned an invalid response.');
  }

  const maxContentChars = config.ai.maxOutputTokens * 12;
  if (content.length > maxContentChars) {
    logger.warn('ai.provider.content_too_large', {
      contentChars: content.length,
      limit: maxContentChars,
    });
    throw new ApiError(502, 'AI_RESPONSE_TOO_LARGE', 'The AI provider returned an oversized response.');
  }

  const usage = payload?.usage && typeof payload.usage === 'object' ? payload.usage : {};
  const outputTokens = safeTokenCount(usage.completion_tokens);
  if (outputTokens !== null && outputTokens > config.ai.maxOutputTokens) {
    logger.warn('ai.provider.token_limit_exceeded', {
      outputTokens,
      limit: config.ai.maxOutputTokens,
    });
    throw new ApiError(502, 'AI_RESPONSE_TOO_LARGE', 'The AI provider exceeded the output token limit.');
  }

  const model =
    typeof payload?.model === 'string' && payload.model.trim()
      ? payload.model.trim().slice(0, 100)
      : config.ai.model;

  return {
    content,
    model,
    finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason.slice(0, 40) : null,
    usage: {
      inputTokens: safeTokenCount(usage.prompt_tokens),
      outputTokens,
      totalTokens: safeTokenCount(usage.total_tokens),
    },
  };
}

module.exports = { isEnabled, completeChat };
