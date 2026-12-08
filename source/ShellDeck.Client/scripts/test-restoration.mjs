import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import headless from '@xterm/headless';
import graphemes from '@xterm/addon-unicode-graphemes';

const fixtures = process.argv[2] ?? fileURLToPath(new URL('../../../tests/ShellDeck.UnitTests/bin/Debug/net11.0/restoration-fixtures.json', import.meta.url));
const cases = JSON.parse(readFileSync(fixtures, 'utf8'));
const { Terminal } = headless;
function write(terminal, bytes) { return new Promise(resolve => terminal.write(bytes, resolve)); }
function view(terminal) {
  const buffer = terminal.buffer.active;
  const lines = [];
  for (let y = 0; y < buffer.length; y++) {
    const line = buffer.getLine(y);
    const cells = [];
    for (let x = 0; x < terminal.cols; x++) {
      const cell = line.getCell(x);
      cells.push([cell.getChars() || (cell.getWidth() ? ' ' : ''), cell.getWidth(), cell.isFgRGB() ? 'rgb' : cell.isFgPalette() ? 'palette' : 'default', cell.getFgColor(), cell.isBgRGB() ? 'rgb' : cell.isBgPalette() ? 'palette' : 'default', cell.getBgColor(),
        cell.isBold(), cell.isDim(), cell.isItalic(), cell.isUnderline(), cell.isBlink(), cell.isInverse(), cell.isInvisible(), cell.isStrikethrough()]);
    }
    lines.push({ wrapped: line.isWrapped, cells });
  }
  return { type: buffer.type, x: buffer.cursorX, y: buffer.cursorY, base: buffer.baseY, lines };
}
let failures = 0;
for (const fixture of cases) {
  const options = { cols: fixture.cols, rows: fixture.rows, scrollback: 1000, allowProposedApi: true };
  const reference = new Terminal(options), restored = new Terminal(options), after = new Terminal(options);
  reference.loadAddon(new graphemes.UnicodeGraphemesAddon());
  restored.loadAddon(new graphemes.UnicodeGraphemesAddon());
  after.loadAddon(new graphemes.UnicodeGraphemesAddon());
  try {
    await write(reference, Buffer.from(fixture.prefix, 'base64'));
    const replies = []; restored.onData(data => replies.push(data));
    await write(restored, Buffer.from(fixture.restore, 'base64'));
    assert.deepEqual(replies, [], 'restoration must not generate terminal replies');
    assert.deepEqual(view(restored), view(reference), 'restored screen differs before live continuation');
    const suffix = Buffer.from(fixture.suffix, 'base64');
    await write(reference, suffix); await write(restored, suffix);
    assert.deepEqual(view(restored), view(reference), 'restored screen differs after live continuation');
    await write(after, Buffer.from(fixture.afterRestore, 'base64'));
    assert.deepEqual(view(after), view(reference), 'server state differs after consuming live continuation');
    assert.deepEqual(restored.modes, reference.modes, 'input modes differ');
    console.log(`PASS ${fixture.name}`);
  } catch (error) {
    failures++;
    console.error(`FAIL ${fixture.name}: ${error.message.slice(0, 900)}`);
  } finally { reference.dispose(); restored.dispose(); after.dispose(); }
}
if (failures) process.exitCode = 1;
else console.log(`${cases.length} real xterm restoration cases passed`);
