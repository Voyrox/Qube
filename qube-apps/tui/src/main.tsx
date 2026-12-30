#!/usr/bin/env node
import {StatusMessage} from '@inkjs/ui';
import {Box, Text, render, useApp} from 'ink';
import {useEffect, type ReactNode} from 'react';
import {structuredCommand} from './commands.js';
import {Launcher} from './launcher.js';
import {createRuntime, errorText} from './runtime.js';
import {ContainerRows, detailFields, DetailRows, DetailTitle, muted, Panel, Summary} from './views.js';

const runtime = createRuntime(process.argv[1]);

function Print({children}: {children: ReactNode}) {
    const {exit} = useApp();
    useEffect(() => { exit(); }, [exit]);
    return <>{children}</>;
}

async function print(node: ReactNode) {
    await render(<Print>{node}</Print>, {patchConsole: false, interactive: false}).waitUntilExit();
}

async function main(args: string[]) {
    const terminal = process.stdout.isTTY && process.stdin.isTTY && process.env.TERM !== 'dumb';
    const native = args[0] === 'completion' || args[0] === '__complete' || args[0] === '__completeNoDesc'
        || args.some(arg => arg === '--no-color' || arg.startsWith('--no-color='));
    if (!terminal || native) return runtime.run(args);

    if (args.length === 0) {
        let notice: string | undefined;
        for (;;) {
            const result = await render(<Launcher runtime={runtime} notice={notice}/>, {alternateScreen: true})
                .waitUntilExit() as {args: string[]} | undefined;
            if (!result) return 0;
            try {
                const status = await runtime.run(result.args);
                // Leave the native command's output visible until the user returns to the prompt.
                await waitForReturn();
                notice = status === 0 ? 'Command completed.' : `Command exited with status ${status}.`;
            } catch (error) {
                notice = errorText(error);
            }
        }
    }

    const width = process.stdout.columns || 80;
    const compact = width < 64;
    const command = structuredCommand(args);
    if (command?.kind === 'list') {
        const rows = await runtime.list();
        await print(<Box width={width} flexDirection="column">
            {width >= 46 && <Summary rows={rows}/>}
            <Panel title="LOCAL CONTAINERS">
                {rows.length ? <ContainerRows rows={rows} width={width}/>
                    : <Box paddingX={1}><Text color={muted}>No tracked containers.</Text></Box>}
            </Panel>
        </Box>);
        return 0;
    }
    if (command?.kind === 'info') {
        const details = await runtime.info(command.name);
        await print(<Box width={width} flexDirection="column">
            <Panel title="CONTAINER DETAILS">
                <Box paddingX={1} marginBottom={1}><DetailTitle details={details}/></Box>
                <DetailRows fields={detailFields(details)} compact={compact}/>
            </Panel>
        </Box>);
        return 0;
    }
    // Commands that stream or take input keep the original process's terminal.
    return runtime.run(args);
}

function waitForReturn() {
    return new Promise<void>(resolve => {
        process.stdout.write('\nPress Enter to return to Qube… ');
        process.stdin.once('data', () => {
            process.stdin.pause();
            resolve();
        });
        process.stdin.resume();
        process.stdin.ref();
    });
}

try {
    process.exitCode = await main(process.argv.slice(2));
} catch (error) {
    if (process.stderr.isTTY && process.env.TERM !== 'dumb') {
        await render(<Print><StatusMessage variant="error">{errorText(error)}</StatusMessage></Print>,
            {stdout: process.stderr, patchConsole: false}).waitUntilExit();
    } else {
        process.stderr.write(`qube: ${errorText(error)}\n`);
    }
    process.exitCode = 1;
}
