import { describe, expect, it } from 'vitest';
import {
  LOCAL_DEV_ORIGIN,
  resolveAiConfig,
  scopeGateLinks,
  tracingLinks,
} from './ai-config';
import { resolveConfig } from './config';

describe('resolveAiConfig', () => {
  it('is off, with no origins, by default on production', () => {
    const config = resolveConfig({}, 'production');
    expect(resolveAiConfig({}, config)).toEqual({
      enabled: false,
      allowedOrigins: [],
      dailyLimitUsd: 0.5,
      scopeGate: 'off',
      orchestrator: 'direct',
      tracing: false,
      weekly: false,
      weeklyTelegram: 'summary',
    });
  });

  it('turns on only with PORTFOLIO_AI_ENABLED=true', () => {
    const config = resolveConfig({}, 'production');
    expect(
      resolveAiConfig({ PORTFOLIO_AI_ENABLED: 'true' }, config).enabled,
    ).toBe(true);
    expect(resolveAiConfig({ PORTFOLIO_AI_ENABLED: '1' }, config).enabled).toBe(
      false,
    );
  });

  it('derives origins from the custom domain and its redirects', () => {
    const config = resolveConfig(
      {
        PORTFOLIO_DOMAIN: 'example.com',
        PORTFOLIO_DOMAIN_REDIRECTS: 'www.example.com',
      },
      'production',
    );
    expect(resolveAiConfig({}, config).allowedOrigins).toEqual([
      'https://example.com',
      'https://www.example.com',
    ]);
  });

  it('adds explicit origins, normalized, and localhost on personal stages', () => {
    const config = resolveConfig({}, 'gmj');
    const ai = resolveAiConfig(
      { PORTFOLIO_AI_ALLOWED_ORIGINS: 'https://abc.cloudfront.net/ , ' },
      config,
    );
    expect(ai.allowedOrigins).toEqual([
      'https://abc.cloudfront.net',
      LOCAL_DEV_ORIGIN,
    ]);
  });

  it('rejects plain http origins and invalid limits', () => {
    const config = resolveConfig({}, 'production');
    expect(() =>
      resolveAiConfig(
        { PORTFOLIO_AI_ALLOWED_ORIGINS: 'http://evil.com' },
        config,
      ),
    ).toThrow();
    expect(() =>
      resolveAiConfig({ PORTFOLIO_AI_DAILY_LIMIT_USD: 'lots' }, config),
    ).toThrow();
    expect(
      resolveAiConfig({ PORTFOLIO_AI_DAILY_LIMIT_USD: '2' }, config)
        .dailyLimitUsd,
    ).toBe(2);
  });

  it('reads the scope gate mode and only links its secret when it runs', () => {
    const config = resolveConfig({}, 'production');
    const mode = (value?: string) =>
      resolveAiConfig({ PORTFOLIO_AI_SCOPE_GATE: value }, config);
    expect(mode().scopeGate).toBe('off');
    expect(mode(' shadow ').scopeGate).toBe('shadow');
    expect(mode('enforce').scopeGate).toBe('enforce');
    expect(() => mode('on')).toThrow(/PORTFOLIO_AI_SCOPE_GATE/);

    let created = 0;
    const secret = () => ++created;
    expect(scopeGateLinks(mode(), secret)).toEqual([]);
    expect(created).toBe(0);
    expect(scopeGateLinks(mode('shadow'), secret)).toEqual([1]);
    expect(scopeGateLinks(mode('enforce'), secret)).toEqual([2]);
  });

  it('reads the orchestrator and tracing, and only links LangSmith when tracing', () => {
    const config = resolveConfig({}, 'production');
    const resolve = (orchestrator?: string, tracing?: string) =>
      resolveAiConfig(
        {
          PORTFOLIO_AI_ORCHESTRATOR: orchestrator,
          PORTFOLIO_AI_TRACING: tracing,
        },
        config,
      );
    expect(resolve().orchestrator).toBe('direct');
    expect(resolve(' langgraph ').orchestrator).toBe('langgraph');
    expect(() => resolve('langchain')).toThrow(/PORTFOLIO_AI_ORCHESTRATOR/);
    expect(resolve('langgraph', 'true').tracing).toBe(true);
    expect(resolve('langgraph', 'false').tracing).toBe(false);
    expect(() => resolve('langgraph', 'yes')).toThrow(/PORTFOLIO_AI_TRACING/);
    // Only the graph is traced.
    expect(() => resolve(undefined, 'true')).toThrow(/needs/);
    expect(() => resolve('direct', 'true')).toThrow(/needs/);

    let created = 0;
    const secret = () => ++created;
    expect(tracingLinks(resolve('langgraph'), secret)).toEqual([]);
    expect(created).toBe(0);
    expect(tracingLinks(resolve('langgraph', 'true'), secret)).toEqual([1]);
  });

  it('reads the weekly analysis flags, which need the AI backend', () => {
    const config = resolveConfig({}, 'gmj');
    const resolve = (env: Record<string, string>) =>
      resolveAiConfig({ PORTFOLIO_AI_ENABLED: 'true', ...env }, config);
    expect(resolve({}).weekly).toBe(false);
    expect(resolve({ PORTFOLIO_AI_WEEKLY: 'true' }).weekly).toBe(true);
    expect(() => resolve({ PORTFOLIO_AI_WEEKLY: 'yes' })).toThrow(
      /PORTFOLIO_AI_WEEKLY/,
    );
    expect(() =>
      resolveAiConfig({ PORTFOLIO_AI_WEEKLY: 'true' }, config),
    ).toThrow(/needs PORTFOLIO_AI_ENABLED/);
    expect(resolve({}).weeklyTelegram).toBe('summary');
    expect(
      resolve({ PORTFOLIO_AI_WEEKLY_TELEGRAM: ' full ' }).weeklyTelegram,
    ).toBe('full');
    expect(() => resolve({ PORTFOLIO_AI_WEEKLY_TELEGRAM: 'all' })).toThrow(
      /PORTFOLIO_AI_WEEKLY_TELEGRAM/,
    );
  });
});
