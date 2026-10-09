import { describe, it, expect } from 'vitest';
import { formatApiError } from '../src/model/apierror.js';

describe('formatApiError', () => {
  it('keeps a plain detail string', () => {
    expect(formatApiError(502, { detail: 'Gradio is down' })).toBe('Gradio is down');
  });

  it('formats FastAPI validation errors (422 detail arrays) readably', () => {
    const body = { detail: [
      { type: 'missing', loc: ['body', 'filename'], msg: 'Field required' },
      { type: 'value_error', loc: ['query', 'end'], msg: 'Input should be greater than 0' },
      { type: 'value_error', loc: ['body'], msg: 'Value error, original_bpm and target_bpm go together' },
    ] };
    expect(formatApiError(422, body)).toBe(
      'filename: Field required; end: Input should be greater than 0; '
      + 'original_bpm and target_bpm go together');
  });

  it('falls back to message, then JSON, then the status', () => {
    expect(formatApiError(500, { message: 'boom' })).toBe('boom');
    expect(formatApiError(500, { weird: 1 })).toBe('{"weird":1}');
    expect(formatApiError(503, null)).toBe('HTTP 503');
    expect(formatApiError(422, { detail: [] })).toBe('HTTP 422');
  });
});
