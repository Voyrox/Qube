import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync, copyFileSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {test} from 'node:test';
import {parseCommand, structuredCommand} from '../dist/commands.js';
import {createRuntime} from '../dist/runtime.js';
import {detailFields} from '../dist/views.js';

const cli = fileURLToPath(new URL('../dist/main.js', import.meta.url));

test('the prompt preserves quoted, escaped, empty, and literal arguments', () => {
    assert.deepEqual(parseCommand(`qube run --cmd "echo $HOME && echo hi" --env 'NAME=Jane Doe' "" a\\ b`),
        ['run', '--cmd', 'echo $HOME && echo hi', '--env', 'NAME=Jane Doe', '', 'a b']);
    assert.throws(() => parseCommand(`run 'unfinished`), /Close the quoted argument/);
    assert.throws(() => parseCommand('run \\'), /trailing escape/);
});

test('only bare list aliases and info requests are intercepted', () => {
    assert.deepEqual(structuredCommand(['ps']), {kind: 'list'});
    assert.deepEqual(structuredCommand(['info', 'edge-proxy']), {kind: 'info', name: 'edge-proxy'});
    assert.equal(structuredCommand(['info', '--help']), undefined);
    assert.equal(structuredCommand(['ls', '--json']), undefined);
});

test('lists and inspects the native CLI; piped commands preserve output and status', {skip: process.platform === 'win32'}, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'qube-cli-'));
    const binary = join(directory, 'native');
    t.after(() => rmSync(directory, {recursive: true, force: true}));
    copyFileSync(new URL('./fixtures/native.mjs', import.meta.url), binary);
    chmodSync(binary, 0o755);
    const previousBinary = process.env.QUBE_BIN;
    process.env.QUBE_BIN = binary;
    t.after(() => {
        if (previousBinary === undefined) delete process.env.QUBE_BIN;
        else process.env.QUBE_BIN = previousBinary;
    });
    const runtime = createRuntime(cli);

    assert.equal((await runtime.list()).length, 5);
    const details = await runtime.info('qube-hub');
    assert.equal(details.pid, '4366');
    assert.ok(detailFields(details).some(([, value]) => value === 'API_TOKEN'));
    assert.ok(!detailFields(details).some(([, value]) => value.includes('fixture-secret')));
    await assert.rejects(runtime.info('missing'), /container not found/);

    const result = spawnSync(process.execPath, [cli, 'stop', 'my container'], {encoding: 'utf8'});
    assert.equal(result.status, 7, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), ['stop', 'my container']);
});
