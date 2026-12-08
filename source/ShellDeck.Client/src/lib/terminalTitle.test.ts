import { describe, expect, it } from 'vitest';
import { normalizeTerminalTitle } from './terminalTitle';

describe('terminal title normalization', () => {
  it.each([
    ['\ufeff \nBuild\u007f\u009f\t \u2029', 'Build'],
    ['<script>alert(1)</script>', '<script>alert(1)</script>'],
    ['\u0085\t\n', ''],
    ['a'.repeat(79) + '🐚tail', 'a'.repeat(79)],
    ['a'.repeat(78) + '🐚tail', 'a'.repeat(78) + '🐚'],
  ])('normalizes %j consistently with the server', (input, expected) => {
    expect(normalizeTerminalTitle(input)).toBe(expected);
  });
});
