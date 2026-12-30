import {Badge} from '@inkjs/ui';
import {Box, Text, useStdout} from 'ink';
import {useEffect, useState, type ReactNode} from 'react';
import {clean, type Container, type Details} from './runtime.js';

export const accent = '#f6821f';
export const muted = '#a3a3a3';
const panelBorder = '#504942';
const green = '#82cf9d';
const amber = '#f5c56c';

export function useTerminal() {
    const {stdout} = useStdout();
    const terminal = stdout as typeof process.stdout;
    const [size, setSize] = useState(() => ({width: terminal.columns || 80, height: terminal.rows || 24}));
    useEffect(() => {
        const resize = () => setSize({width: terminal.columns || 80, height: terminal.rows || 24});
        terminal.on('resize', resize);
        return () => { terminal.off('resize', resize); };
    }, [terminal]);
    return size;
}

export function Summary({rows}: {rows: Container[]}) {
    const running = rows.filter(row => row.status === 'running').length;
    const stopped = rows.filter(row => row.status === 'stopped').length;
    return <Box gap={2} paddingX={1}>
        <Text color={muted}><Text color={accent} bold>{rows.length}</Text> tracked</Text>
        <Text color={muted}><Text color={green} bold>{running}</Text> running</Text>
        <Text color={muted}><Text color={amber} bold>{stopped}</Text> stopped</Text>
        <Text color={muted}>{rows.length - running - stopped} exited</Text>
    </Box>;
}

function statusColor(status: string) {
    if (status === 'running') return green;
    if (status === 'stopped') return amber;
    return muted;
}

function Cell({width, children, color}: {width?: number; children: string; color?: string}) {
    return <Box width={width} flexGrow={width ? 0 : 1} flexShrink={0} minWidth={0}>
        <Text color={color} wrap="truncate-end">{clean(children)}</Text>
    </Box>;
}

export function ContainerRows({rows, width, selected}: {
    rows: Container[]; width: number; selected?: number;
}) {
    const compact = width < 64;
    const nameWidth = compact ? undefined : Math.floor(width * 0.26);
    return <>
        <Box paddingX={1} gap={1}>
            <Cell width={1}>{' '}</Cell>
            <Cell width={nameWidth} color={muted}>CONTAINER</Cell>
            <Cell width={9} color={muted}>STATUS</Cell>
            {!compact && <>
                <Cell color={muted}>IMAGE</Cell>
                <Cell width={width >= 83 ? 13 : 8} color={muted}>PORTS</Cell>
                <Cell width={8} color={muted}>UPTIME</Cell>
            </>}
        </Box>
        {rows.map((row, index) => <Box key={`${row.name}-${row.pid}-${index}`} paddingX={1} gap={1}>
            <Cell width={1} color={accent}>{selected === index ? '›' : ' '}</Cell>
            <Cell width={nameWidth} color={selected === index ? accent : undefined}>{row.name}</Cell>
            <Cell width={9} color={statusColor(row.status)}>{row.status}</Cell>
            {!compact && <>
                <Cell color={muted}>{row.image}</Cell>
                <Cell width={width >= 83 ? 13 : 8}>{row.ports}</Cell>
                <Cell width={8}>{row.uptime}</Cell>
            </>}
        </Box>)}
    </>;
}

export function detailFields(details: Details): [string, string][] {
    return [
        ['Image', details.image],
        ['PID', details.pid],
        ['Uptime', details.uptime],
        ['Created', details.created],
        ['Network', details.network],
        ['Ports', details.ports],
        ['Command', details.command?.join(' ') || '—'],
        ['Working directory', details.working_directory || '—'],
        ...(details.volumes?.map(([host, guest]): [string, string] => ['Volume', `${host} → ${guest}`]) ?? []),
        // Environment values can contain secrets. Show the variable names in the styled view.
        ...(details.environment?.map((value): [string, string] => ['Env key', value.split('=', 1)[0]]) ?? []),
    ];
}

export function DetailTitle({details}: {details: Details}) {
    return <Box gap={1}>
        <Badge color={statusColor(details.status)}>{clean(details.status)}</Badge>
        <Text bold wrap="truncate-end">{clean(details.name)}</Text>
    </Box>;
}

export function DetailRows({fields, compact, clipped}: {
    fields: [string, string][]; compact: boolean; clipped?: boolean;
}) {
    return <Box flexDirection="column" paddingX={1}>
        {fields.map(([label, value], index) => <Box key={`${label}-${index}`} gap={1}>
            <Box width={compact ? 10 : 18} flexShrink={0}>
                <Text color={muted} wrap="truncate-end">{label === 'Working directory' && compact ? 'Workdir' : label}</Text>
            </Box>
            <Box flexShrink={1} minWidth={0}><Text wrap={clipped ? 'truncate-end' : 'wrap'}>{clean(value)}</Text></Box>
        </Box>)}
    </Box>;
}

export function Panel({title, hint, fill = false, children}: {
    title: string; hint?: string; fill?: boolean; children: ReactNode;
}) {
    return <Box flexDirection="column" borderStyle="round" borderColor={panelBorder}
        flexGrow={fill ? 1 : 0} flexShrink={fill ? 1 : 0} overflow={fill ? 'hidden' : 'visible'}>
        <Box paddingX={1} justifyContent="space-between" gap={1} marginBottom={1}>
            <Text bold color={accent} wrap="truncate-end">{title}</Text>
            {hint && <Text color={muted} wrap="truncate-end">{hint}</Text>}
        </Box>
        {children}
    </Box>;
}
