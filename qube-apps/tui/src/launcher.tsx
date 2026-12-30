import {Spinner} from '@inkjs/ui';
import {Box, Text, useApp, useInput} from 'ink';
import {useEffect, useRef, useState} from 'react';
import {commands, parseCommand, structuredCommand} from './commands.js';
import {clean, errorText, type Container, type Details, type Runtime} from './runtime.js';
import {accent, ContainerRows, detailFields, DetailRows, DetailTitle, muted, Panel, Summary, useTerminal} from './views.js';

type Result = {args: string[]};

export function Launcher({runtime, notice}: {runtime: Runtime; notice?: string}) {
    const {exit} = useApp();
    const {width, height} = useTerminal();
    const compact = width < 64;
    const [tab, setTab] = useState<'containers' | 'commands'>('containers');
    const [rows, setRows] = useState<Container[]>([]);
    const [loading, setLoading] = useState(true);
    const [listError, setListError] = useState('');
    const [promptError, setPromptError] = useState('');
    const [refresh, setRefresh] = useState(0);
    const draft = useRef({value: '', cursor: 0});
    const [prompt, setPrompt] = useState(draft.current);
    const [pending, setPending] = useState<Result>();
    const [selection, setSelection] = useState(0);
    const [request, setRequest] = useState<{name: string}>();
    const [detail, setDetail] = useState<Details>();
    const [detailError, setDetailError] = useState('');
    const [scroll, setScroll] = useState(0);

    useEffect(() => {
        if (pending) exit(pending);
    }, [exit, pending]);

    useEffect(() => {
        const controller = new AbortController();
        runtime.list(controller.signal).then(data => {
            if (!controller.signal.aborted) {
                setRows(data);
                setListError('');
                setLoading(false);
            }
        }, error => {
            if (!controller.signal.aborted) {
                setListError(errorText(error));
                setLoading(false);
            }
        });
        return () => controller.abort();
    }, [runtime, refresh]);

    useEffect(() => {
        if (!request) return;
        const controller = new AbortController();
        runtime.info(request.name, controller.signal).then(data => {
            if (!controller.signal.aborted) setDetail(data);
        }, error => {
            if (!controller.signal.aborted) setDetailError(errorText(error));
        });
        return () => controller.abort();
    }, [runtime, request]);

    const target = request?.name;
    const message = promptError || notice;
    const showSummary = width >= 46 && height >= 14 && !loading && !listError;
    const hasRowHeading = target ? Boolean(detail) : tab === 'containers' && !loading && !listError && rows.length > 0;
    // Prompt (3), tabs (1), panel border and title (4), footer (1).
    const fixedRows = 9 + Number(showSummary) + Number(hasRowHeading) + Number(Boolean(message));
    const pageSize = Math.max(1, height - fixedRows);
    const selected = Math.min(selection, Math.max(rows.length - 1, 0));
    const first = Math.max(0, selected - pageSize + 1);
    const fields = detail ? detailFields(detail) : [];
    const lastScroll = Math.max(0, fields.length - pageSize);
    const detailStart = Math.min(scroll, lastScroll);
    const query = prompt.value.trim().toLowerCase();
    const matches = commands.filter(item => `${item.usage} ${item.description}`.toLowerCase().includes(query));
    const commandStart = Math.min(scroll, Math.max(0, matches.length - pageSize));

    function updatePrompt(value: string, cursor: number) {
        draft.current = {value, cursor};
        setPrompt(draft.current);
        setPromptError('');
    }

    function closeDetail() {
        setRequest(undefined);
        setDetail(undefined);
        setDetailError('');
        setScroll(0);
    }

    function loadDetail(name: string) {
        if (name === target && !detailError) return;
        setRequest({name});
        setDetail(undefined);
        setDetailError('');
        setScroll(0);
    }

    function loadList() {
        closeDetail();
        setTab('containers');
        setLoading(true);
        setRefresh(value => value + 1);
    }

    function submit() {
        try {
            const args = parseCommand(draft.current.value);
            if (args.length === 0) {
                if (!target && tab === 'containers' && !loading && !listError && rows[selected]) {
                    loadDetail(rows[selected].name);
                }
                updatePrompt('', 0);
                return;
            }
            const command = structuredCommand(args);
            if (command?.kind === 'list') loadList();
            else if (command?.kind === 'info') loadDetail(command.name);
            else if (args.length === 1 && (args[0] === 'help' || args[0] === '--help' || args[0] === '-h')) {
                closeDetail();
                setTab('commands');
            } else if (args.length === 1 && args[0] === 'exit') exit();
            else setPending({args});
            updatePrompt('', 0);
        } catch (error) {
            setPromptError(errorText(error));
        }
    }

    useInput((character, key) => {
        if (pending) return;
        if (key.return) {
            submit();
            return;
        }
        if (key.escape) {
            if (draft.current.value) updatePrompt('', 0);
            else if (target) closeDetail();
            else exit();
            return;
        }
        if (key.tab) {
            closeDetail();
            updatePrompt('', 0);
            setTab(value => value === 'containers' ? 'commands' : 'containers');
            return;
        }
        if (key.ctrl) {
            if (character === 'r') loadList();
            return;
        }
        if (key.upArrow || key.downArrow) {
            const step = key.upArrow ? -1 : 1;
            if (target) setScroll(Math.max(0, Math.min(lastScroll, detailStart + step)));
            else if (tab === 'commands') setScroll(Math.max(0, Math.min(matches.length - pageSize, commandStart + step)));
            else setSelection(Math.max(0, Math.min(rows.length - 1, selected + step)));
            return;
        }

        const {value, cursor} = draft.current;
        const characters = [...value];
        if (key.leftArrow || key.rightArrow) {
            const step = key.leftArrow ? -1 : 1;
            updatePrompt(value, Math.min(characters.length, Math.max(0, cursor + step)));
        } else if (key.backspace || key.delete) {
            const position = key.backspace ? Math.max(0, cursor - 1) : cursor;
            if (!key.backspace || cursor > 0) {
                characters.splice(position, 1);
                updatePrompt(characters.join(''), position);
                if (!target && tab === 'commands') setScroll(0);
            }
        } else if (character && !key.meta) {
            const inserted = [...clean(character)];
            characters.splice(cursor, 0, ...inserted);
            updatePrompt(characters.join(''), cursor + inserted.length);
            if (!target && tab === 'commands') setScroll(0);
        }
    });

    const characters = [...prompt.value];
    const inputStart = Math.max(0, prompt.cursor - Math.max(1, width - 16));
    const keys = compact ? 'Tab views · ↑↓ move · Enter · Esc'
        : 'Tab views  ·  ↑↓ move  ·  Enter run / inspect  ·  Ctrl+R refresh  ·  Esc back';
    const title = target ? 'CONTAINER DETAILS' : tab === 'commands' ? 'COMMAND REFERENCE' : 'LOCAL CONTAINERS';
    const range = target && lastScroll > 0 ? `${detailStart + 1}–${Math.min(detailStart + pageSize, fields.length)} / ${fields.length}`
        : !target && tab === 'commands' ? `${matches.length} commands`
        : !target && rows.length > pageSize ? `${first + 1}–${Math.min(first + pageSize, rows.length)} / ${rows.length}` : '';

    return <Box width={width} height={height} flexDirection="column">
        <Box borderStyle="round" borderColor={accent} paddingX={1} gap={1} flexShrink={0}>
            <Text color={accent} bold>qube ❯</Text>
            <Box minWidth={0} flexGrow={1}>
                <Text wrap="truncate-end">
                    {characters.slice(inputStart, prompt.cursor).join('')}
                    <Text inverse color={accent}>{characters[prompt.cursor] || ' '}</Text>
                    {prompt.value ? characters.slice(prompt.cursor + 1).join('')
                        : <Text color={muted}>{compact ? 'Type a command…' : 'Type a command, e.g. list or info <name>'}</Text>}
                </Text>
            </Box>
        </Box>
        {showSummary && <Summary rows={rows}/>}
        <Box paddingX={1} gap={2} flexShrink={0}>
            <Text color={tab === 'containers' && !target ? accent : muted} wrap="truncate-end" bold>01 Containers</Text>
            <Text color={tab === 'commands' && !target ? accent : muted} wrap="truncate-end" bold>02 Commands</Text>
            {target && !compact && <Text color={accent} bold>/ Inspect</Text>}
        </Box>
        <Panel title={title} hint={range || undefined} fill>
            {target ? detail ? <>
                <Box paddingX={1}><DetailTitle details={detail}/></Box>
                <DetailRows fields={fields.slice(detailStart, detailStart + pageSize)} compact={compact} clipped/>
            </> : detailError ? <Line error>{detailError}</Line> : <Box paddingX={1}><Spinner label="Inspecting container…"/></Box>
            : tab === 'commands' ? <>
                {matches.slice(commandStart, commandStart + pageSize).map(command => <Box key={command.usage} paddingX={1} gap={2}>
                    <Box width={compact ? undefined : Math.floor(width * 0.48)} minWidth={0}>
                        <Text color={accent} wrap="truncate-end">{command.usage}</Text>
                    </Box>
                    {!compact && <Box flexShrink={1}><Text color={muted} wrap="truncate-end">{command.description}</Text></Box>}
                </Box>)}
                {!matches.length && <Line>No matching commands.</Line>}
            </> : loading ? <Box paddingX={1}><Spinner label="Reading container state…"/></Box>
                : listError ? <Line error>{listError}</Line>
                : rows.length ? <ContainerRows width={width} rows={rows.slice(first, first + pageSize)} selected={selected - first}/>
                : <Line>No containers yet. Type help to see how to start one.</Line>}
        </Panel>
        {message && <Line error={Boolean(promptError)}>{message}</Line>}
        <Box paddingX={1} flexShrink={0}>
            <Text color={muted} wrap="truncate-end">{keys}</Text>
        </Box>
    </Box>;
}

function Line({children, error}: {children: string; error?: boolean}) {
    return <Box paddingX={1}><Text color={error ? '#ffaaa4' : muted} wrap="truncate-end">{clean(children)}</Text></Box>;
}
