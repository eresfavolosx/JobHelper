"use client";
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import {
    Search, X, Building2, MapPin, DollarSign, FileText,
    ArrowUpRight, Pencil, ExternalLink, Filter, CornerDownLeft,
    ArrowUpDown, Clock
} from 'lucide-react';
import { useAppStore } from '@/lib/store';
import { useUIStore } from '@/lib/uiStore';
import {
    evaluateJobMatch,
    extractJobFacets,
    STAGE_LABELS,
    getJobRecencyTimestamp,
    formatRelativeSearchDate,
    extractMatchSnippet,
    parseSearchQuery
} from '@/lib/job-search';
import { filterJobsByCycle, resolveCyclesFromJobs } from '@/lib/cycle-utils';
import { sanitizeUrl } from '@/lib/utils';

const STAGE_OPTIONS = [
    { id: 'all', label: 'All Stages' },
    { id: 'wishlist', label: 'Wishlist', dot: '#9DA7AE' },
    { id: 'applied', label: 'Applied', dot: '#6B7E67' },
    { id: 'screening', label: 'Initial Screening', dot: '#0ea5e9' },
    { id: 'interviewing', label: 'Interviewing', dot: '#D4A373' },
    { id: 'offer', label: 'Offer', dot: '#10b981' },
    { id: 'accepted', label: 'Accepted', dot: '#22c55e' },
    { id: 'on_hold', label: 'On Hold', dot: '#f59e0b' },
    { id: 'rejected', label: 'Rejected', dot: '#ef4444' },
    { id: 'archived', label: 'Archived', dot: '#94a3b8' }
];

const LOCATION_OPTIONS = [
    { id: 'all', label: 'Any Modality' },
    { id: 'remote', label: 'Remote' },
    { id: 'hybrid', label: 'Hybrid' },
    { id: 'onsite', label: 'On-Site' }
];

const SYNTAX_CHIPS = [
    { prefix: 'company:', label: 'company:' },
    { prefix: 'role:', label: 'role:' },
    { prefix: 'location:', label: 'location:' },
    { prefix: 'stage:', label: 'stage:' },
    { prefix: 'salary:', label: 'salary:' },
    { prefix: 'resume:', label: 'resume:' }
];

const SORT_OPTIONS = [
    { id: 'recent', label: 'Recent Activity' },
    { id: 'relevance', label: 'Best Match' },
    { id: 'newest', label: 'Newest Added' },
    { id: 'company-asc', label: 'Company (A–Z)' }
];

const BOARD_SORT_MAP = {
    recent: 'updated',
    newest: 'newest',
    'company-asc': 'company-asc',
    relevance: 'default'
};

/**
 * Returns the creation/application timestamp (ms) used for 'newest' sorting.
 */
function getJobNewestTimestamp(job) {
    if (!job || typeof job !== 'object') return 0;
    const rawDate = job.appliedAt || job.createdAt || job.dateAdded;
    if (!rawDate) return 0;
    const ms = new Date(rawDate).getTime();
    return Number.isFinite(ms) ? ms : 0;
}

/**
 * Resolves the numeric search cycle number for a job outside the active board cycle.
 */
function resolveJobCycleNumber(job, resolvedCycles, cycleNumberById) {
    if (!job) return null;
    if (job.cycleId && cycleNumberById.has(job.cycleId)) {
        return cycleNumberById.get(job.cycleId);
    }
    const directNum = Number(job.cycleNumber);
    if (Number.isFinite(directNum) && directNum > 0) {
        return directNum;
    }
    for (const c of resolvedCycles) {
        if (c?.acceptedJobId && c.acceptedJobId === job.id && c.cycleNumber) {
            return c.cycleNumber;
        }
    }
    const rawDate = job.appliedAt || job.dateAdded || job.createdAt;
    const ms = rawDate ? new Date(rawDate).getTime() : NaN;
    if (Number.isFinite(ms)) {
        for (const c of resolvedCycles) {
            if (!c) continue;
            const startMs = c.startedAt ? new Date(c.startedAt).getTime() : NaN;
            const endMs = c.endedAt ? new Date(c.endedAt).getTime() : Infinity;
            if (c.cycleNumber === 1 && Number.isFinite(endMs) && ms <= endMs) {
                return c.cycleNumber;
            }
            if (Number.isFinite(startMs) && ms >= startMs && ms <= endMs) {
                return c.cycleNumber;
            }
        }
    }
    if (typeof job.cycleId === 'string') {
        const match = job.cycleId.match(/cycle[_-]?(\d+)/i);
        if (match) return Number(match[1]);
    }
    return null;
}

/**
 * Maps diacritic-folded lowercase characters back to original string indices
 * so highlight ranges align cleanly with accented or cased source text.
 */
function buildNormalizedIndexMap(rawText) {
    const str = String(rawText ?? '');
    let norm = '';
    const map = [];

    for (let i = 0; i < str.length;) {
        const cp = str.codePointAt(i);
        const charLen = cp > 0xffff ? 2 : 1;
        const ch = str.slice(i, i + charLen);
        const normCh = ch
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase();
        for (let k = 0; k < normCh.length; k++) {
            norm += normCh[k];
            map.push(i);
        }
        i += charLen;
    }

    return { str, norm, map };
}

/**
 * Highlights matching query tokens using pure React JSX <mark> elements.
 */
function renderHighlightedText(rawText, tokens) {
    const str = String(rawText ?? '');
    if (!str || !Array.isArray(tokens) || tokens.length === 0) {
        return str;
    }

    const cleanTokens = Array.from(
        new Set(
            tokens
                .map(t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim())
                .filter(Boolean)
        )
    );
    if (cleanTokens.length === 0) return str;

    const { norm, map } = buildNormalizedIndexMap(str);
    if (!norm) return str;

    const intervals = [];
    for (const tok of cleanTokens) {
        let searchFrom = 0;
        while (searchFrom <= norm.length - tok.length) {
            const idx = norm.indexOf(tok, searchFrom);
            if (idx === -1) break;
            const origStart = map[idx];
            const normEnd = idx + tok.length;
            const origEnd = normEnd < map.length ? map[normEnd] : str.length;
            if (origEnd > origStart) {
                intervals.push([origStart, origEnd]);
            }
            searchFrom = idx + tok.length;
        }
    }

    if (intervals.length === 0) return str;

    intervals.sort((a, b) => (a[0] - b[0]) || (b[1] - a[1]));
    const merged = [intervals[0]];
    for (let i = 1; i < intervals.length; i++) {
        const [start, end] = intervals[i];
        const last = merged[merged.length - 1];
        if (start <= last[1]) {
            if (end > last[1]) last[1] = end;
        } else {
            merged.push([start, end]);
        }
    }

    const parts = [];
    let cursor = 0;
    for (let i = 0; i < merged.length; i++) {
        const [start, end] = merged[i];
        if (start > cursor) {
            parts.push(str.slice(cursor, start));
        }
        parts.push(
            <mark
                key={`hl-${i}-${start}`}
                style={{
                    backgroundColor: 'rgba(212, 163, 115, 0.34)',
                    color: 'inherit',
                    borderRadius: '3px',
                    padding: '0 2px',
                    fontWeight: 'inherit'
                }}
            >
                {str.slice(start, end)}
            </mark>
        );
        cursor = end;
    }
    if (cursor < str.length) {
        parts.push(str.slice(cursor));
    }

    return parts;
}

export default function GlobalJobSearchModal() {
    const rawJobs = useAppStore(state => state.jobs);
    const cycles = useAppStore(state => state.cycles);
    const selectedCycleId = useAppStore(state => state.selectedCycleId);
    const jobs = useMemo(() => filterJobsByCycle(rawJobs, cycles, selectedCycleId), [rawJobs, cycles, selectedCycleId]);
    const isGlobalSearchOpen = useUIStore(state => state.isGlobalSearchOpen);
    const globalSearchInitialQuery = useUIStore(state => state.globalSearchInitialQuery);
    const closeGlobalSearch = useUIStore(state => state.closeGlobalSearch);
    const openEditJobModal = useUIStore(state => state.openEditJobModal);
    const setBoardFilters = useUIStore(state => state.setBoardFilters);
    const setHighlightedJobId = useUIStore(state => state.setHighlightedJobId);

    const router = useRouter();
    const pathname = usePathname();

    const dialogRef = useRef(null);
    const inputRef = useRef(null);

    const [query, setQuery] = useState('');
    const [companyFilter, setCompanyFilter] = useState('all');
    const [stageFilter, setStageFilter] = useState('all');
    const [locationFilter, setLocationFilter] = useState('all');
    const [sortBy, setSortBy] = useState('recent');
    const [selectedIndex, setSelectedIndex] = useState(0);
    const [wasOpen, setWasOpen] = useState(false);
    const [nowMs] = useState(() => Date.now());

    if (isGlobalSearchOpen !== wasOpen) {
        setWasOpen(isGlobalSearchOpen);
        if (isGlobalSearchOpen) {
            setQuery(globalSearchInitialQuery || '');
            setSelectedIndex(0);
        }
    }

    // Manage native <dialog> showModal() / close() + Safari closedby fallback
    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;

        if (isGlobalSearchOpen) {
            if (!dialog.open) {
                try {
                    dialog.showModal();
                } catch {
                    // Fallback if already open
                }
            }
            const timer = setTimeout(() => {
                inputRef.current?.focus();
            }, 30);
            return () => clearTimeout(timer);
        } else if (dialog.open) {
            dialog.close();
        }
    }, [isGlobalSearchOpen]);

    // Native dialog close listener & mandatory fallback for browsers without <dialog closedby> support
    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;

        const handleClose = () => {
            closeGlobalSearch();
        };

        dialog.addEventListener('close', handleClose);

        let handleBackdropClick;
        if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
            handleBackdropClick = (event) => {
                if (event.target !== dialog) return;
                const rect = dialog.getBoundingClientRect();
                const isDialogContent = (
                    rect.top <= event.clientY &&
                    event.clientY <= rect.top + rect.height &&
                    rect.left <= event.clientX &&
                    event.clientX <= rect.left + rect.width
                );
                if (isDialogContent) return;
                dialog.close();
            };
            dialog.addEventListener('click', handleBackdropClick);
        }

        return () => {
            dialog.removeEventListener('close', handleClose);
            if (handleBackdropClick) {
                dialog.removeEventListener('click', handleBackdropClick);
            }
        };
    }, [closeGlobalSearch]);

    const facets = useMemo(() => extractJobFacets(jobs), [jobs]);

    const { resolvedCycles, cycleNumberById } = useMemo(() => {
        const resolved = resolveCyclesFromJobs(rawJobs, cycles);
        const byId = new Map();
        for (const c of resolved) {
            if (c?.id && c.cycleNumber) {
                byId.set(c.id, c.cycleNumber);
            }
        }
        return { resolvedCycles: resolved, cycleNumberById: byId };
    }, [rawJobs, cycles]);

    const activeCycleJobIds = useMemo(() => {
        return new Set((Array.isArray(jobs) ? jobs : []).map(j => j?.id).filter(Boolean));
    }, [jobs]);

    const parsedQuery = useMemo(() => parseSearchQuery(query), [query]);

    const highlightTokens = useMemo(() => {
        const base = parsedQuery.textTokens;
        const forField = (field) => {
            const fieldVals = parsedQuery.fieldFilters
                .filter(f => f.field === field)
                .map(f => f.value);
            return fieldVals.length > 0 ? [...base, ...fieldVals] : base;
        };
        return {
            role: forField('role'),
            company: forField('company'),
            location: forField('location'),
            salary: forField('salary'),
            resume: forField('resume'),
            notes: forField('notes'),
            description: forField('description')
        };
    }, [parsedQuery]);

    const results = useMemo(() => {
        const searchPool = (query.trim().length > 0 || companyFilter !== 'all') && Array.isArray(rawJobs)
            ? rawJobs
            : jobs;
        if (!Array.isArray(searchPool)) return [];
        const matched = [];

        for (const job of searchPool) {
            if (!job || job.status === 'deleted') continue;
            const evalResult = evaluateJobMatch(job, {
                query,
                companyFilter,
                stageFilter,
                locationFilter,
                nowMs
            });
            if (evalResult.matches) {
                matched.push({
                    job,
                    score: evalResult.score,
                    matchedFields: evalResult.matchedFields
                });
            }
        }

        matched.sort((a, b) => {
            if (sortBy === 'relevance') {
                if (b.score !== a.score) return b.score - a.score;
                return getJobRecencyTimestamp(b.job) - getJobRecencyTimestamp(a.job);
            }
            if (sortBy === 'newest') {
                const bTime = getJobNewestTimestamp(b.job);
                const aTime = getJobNewestTimestamp(a.job);
                if (bTime !== aTime) return bTime - aTime;
                return b.score - a.score;
            }
            if (sortBy === 'company-asc') {
                const cmp = String(a.job?.company || '').localeCompare(
                    String(b.job?.company || ''),
                    undefined,
                    { sensitivity: 'base' }
                );
                if (cmp !== 0) return cmp;
                return getJobRecencyTimestamp(b.job) - getJobRecencyTimestamp(a.job);
            }
            // 'recent' (default): most recently active first, then relevance score
            const recencyDiff = getJobRecencyTimestamp(b.job) - getJobRecencyTimestamp(a.job);
            if (recencyDiff !== 0) return recencyDiff;
            return b.score - a.score;
        });

        return matched;
    }, [jobs, rawJobs, query, companyFilter, stageFilter, locationFilter, sortBy, nowMs]);

    const trashMatchCount = useMemo(() => {
        if (results.length > 0 || !query.trim() || !Array.isArray(rawJobs)) return 0;
        let count = 0;
        for (const job of rawJobs) {
            if (!job || job.status !== 'deleted') continue;
            const evalResult = evaluateJobMatch(job, {
                query,
                companyFilter,
                locationFilter,
                includeDeleted: true,
                nowMs
            });
            if (evalResult.matches) count++;
        }
        return count;
    }, [results.length, query, rawJobs, companyFilter, locationFilter, nowMs]);

    const safeSelectedIndex = results.length > 0
        ? Math.min(selectedIndex, results.length - 1)
        : 0;

    const handleViewOnBoard = useCallback((job) => {
        if (!job) return;
        const visibleInCurrentCycle = Array.isArray(jobs) && jobs.some(j => j?.id === job.id);
        if (selectedCycleId !== 'all' && !visibleInCurrentCycle) {
            useAppStore.getState().setSelectedCycleId('all');
        }
        setBoardFilters({
            boardSearchQuery: '',
            boardCompanyFilter: 'all',
            boardStageFilter: 'all',
            boardLocationFilter: 'all',
            boardQuickFilter: 'all'
        });
        setHighlightedJobId(job.id);
        closeGlobalSearch();

        if (pathname !== '/kanban') {
            router.push(`/kanban#${job.status || 'wishlist'}`);
        } else {
            const scrollToCard = () => {
                const cardEl = document.getElementById(`job-card-${job.id}`) || document.getElementById(job.status);
                if (cardEl) {
                    cardEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
                }
            };
            if (!visibleInCurrentCycle && typeof window !== 'undefined') {
                window.requestAnimationFrame(scrollToCard);
            } else {
                scrollToCard();
            }
        }
    }, [jobs, selectedCycleId, setBoardFilters, setHighlightedJobId, closeGlobalSearch, pathname, router]);

    const handleApplyFilterToBoard = useCallback(() => {
        setBoardFilters({
            boardSearchQuery: query,
            boardCompanyFilter: companyFilter,
            boardStageFilter: stageFilter,
            boardLocationFilter: locationFilter,
            boardSortBy: BOARD_SORT_MAP[sortBy] || 'default'
        });
        closeGlobalSearch();
        if (pathname !== '/kanban') {
            router.push('/kanban');
        }
    }, [query, companyFilter, stageFilter, locationFilter, sortBy, setBoardFilters, closeGlobalSearch, pathname, router]);

    const handleEditJob = useCallback((job, e) => {
        if (e) e.stopPropagation();
        closeGlobalSearch();
        openEditJobModal(job);
    }, [closeGlobalSearch, openEditJobModal]);

    const handleKeyDown = (e) => {
        if (e.nativeEvent?.isComposing || e.isComposing) return;

        if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (results.length > 0) {
                setSelectedIndex(prev => (prev + 1) % results.length);
            }
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (results.length > 0) {
                setSelectedIndex(prev => (prev - 1 + results.length) % results.length);
            }
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (e.metaKey || e.ctrlKey) {
                handleApplyFilterToBoard();
            } else if (results[safeSelectedIndex]?.job) {
                handleViewOnBoard(results[safeSelectedIndex].job);
            } else if (query.trim() || companyFilter !== 'all' || stageFilter !== 'all' || locationFilter !== 'all') {
                handleApplyFilterToBoard();
            }
        }
    };

    const insertPrefix = (prefix) => {
        setQuery(prev => {
            const trimmed = prev.trim();
            return trimmed ? `${trimmed} ${prefix}` : prefix;
        });
        inputRef.current?.focus();
    };

    const hasActiveFilters = Boolean(
        query.trim() || companyFilter !== 'all' || stageFilter !== 'all' || locationFilter !== 'all' || sortBy !== 'recent'
    );

    return (
        <dialog
            ref={dialogRef}
            {...({ closedby: 'any' })}
            aria-labelledby="global-search-title"
            className="global-search-dialog"
            style={{
                width: 'min(94vw, 720px)',
                maxHeight: '86vh',
                margin: '6vh auto auto',
                padding: 0,
                border: '1px solid var(--border-subtle)',
                borderRadius: '18px',
                background: 'var(--bg-panel)',
                color: 'var(--text-primary)',
                boxShadow: '0 24px 64px rgba(0, 0, 0, 0.55)',
                overflow: 'hidden'
            }}
        >
            <div style={{ display: 'flex', flexDirection: 'column', maxHeight: '86vh' }}>
                {/* Header & Semantic <search> Landmark */}
                <div style={{
                    padding: '16px 18px 12px',
                    borderBottom: '1px solid var(--border-subtle)',
                    background: 'var(--bg-card)'
                }}>
                    <div style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        marginBottom: '10px'
                    }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <Search size={16} color="var(--accent-primary)" aria-hidden="true" />
                            <h2 id="global-search-title" style={{ fontSize: '0.92rem', fontWeight: 700, margin: 0 }}>
                                Find Roles Across System
                            </h2>
                            <span style={{
                                fontSize: '0.72rem',
                                padding: '2px 8px',
                                borderRadius: '999px',
                                background: 'rgba(107, 126, 103, 0.16)',
                                color: 'var(--accent-primary)',
                                fontWeight: 700
                            }}>
                                {results.length} {results.length === 1 ? 'role' : 'roles'}
                            </span>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            {hasActiveFilters && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setQuery('');
                                        setCompanyFilter('all');
                                        setStageFilter('all');
                                        setLocationFilter('all');
                                        setSortBy('recent');
                                        setSelectedIndex(0);
                                        inputRef.current?.focus();
                                    }}
                                    style={{
                                        padding: '4px 9px',
                                        borderRadius: '999px',
                                        fontSize: '0.72rem',
                                        fontWeight: 700,
                                        background: 'rgba(200, 90, 62, 0.12)',
                                        border: '1px solid rgba(200, 90, 62, 0.32)',
                                        color: 'var(--error)',
                                        cursor: 'pointer'
                                    }}
                                >
                                    Reset All
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={closeGlobalSearch}
                                aria-label="Close role search"
                                style={{
                                    width: '28px',
                                    height: '28px',
                                    borderRadius: '8px',
                                    background: 'var(--glass-highlight)',
                                    border: '1px solid var(--border-subtle)',
                                    color: 'var(--text-secondary)',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    cursor: 'pointer'
                                }}
                            >
                                <X size={15} />
                            </button>
                        </div>
                    </div>

                    <search>
                        <form
                            onSubmit={(e) => {
                                e.preventDefault();
                                handleApplyFilterToBoard();
                            }}
                        >
                            <label htmlFor="global-role-search-input" className="sr-only">
                                Search roles by company, title, location, stage, salary, resume, or notes
                            </label>
                            <div style={{ position: 'relative' }}>
                                <Search
                                    size={17}
                                    color="var(--text-secondary)"
                                    aria-hidden="true"
                                    style={{
                                        position: 'absolute',
                                        left: '13px',
                                        top: '50%',
                                        transform: 'translateY(-50%)',
                                        pointerEvents: 'none'
                                    }}
                                />
                                <input
                                    ref={inputRef}
                                    id="global-role-search-input"
                                    name="q"
                                    type="search"
                                    value={query}
                                    onChange={(e) => {
                                        setQuery(e.target.value);
                                        setSelectedIndex(0);
                                    }}
                                    onKeyDown={handleKeyDown}
                                    autoCorrect="off"
                                    autoCapitalize="off"
                                    spellCheck={false}
                                    placeholder="Search by company, role, location, salary, resume, or notes..."
                                    style={{
                                        width: '100%',
                                        padding: '11px 38px 11px 40px',
                                        fontSize: '0.95rem',
                                        borderRadius: '12px',
                                        background: 'var(--bg-panel)',
                                        border: '1px solid var(--border-subtle)',
                                        color: 'var(--text-primary)'
                                    }}
                                />
                                {query && (
                                    <button
                                        type="button"
                                        aria-label="Clear search query"
                                        onClick={() => {
                                            setQuery('');
                                            setSelectedIndex(0);
                                            inputRef.current?.focus();
                                        }}
                                        style={{
                                            position: 'absolute',
                                            right: '10px',
                                            top: '50%',
                                            transform: 'translateY(-50%)',
                                            background: 'none',
                                            border: 'none',
                                            color: 'var(--text-secondary)',
                                            cursor: 'pointer',
                                            padding: '4px',
                                            display: 'inline-flex'
                                        }}
                                    >
                                        <X size={15} />
                                    </button>
                                )}
                            </div>
                        </form>
                    </search>

                    {/* Quick Parameter Prefix Helpers */}
                    <div style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '5px',
                        flexWrap: 'wrap',
                        marginTop: '8px'
                    }}>
                        <span style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
                            Parameters:
                        </span>
                        {SYNTAX_CHIPS.map(chip => (
                            <button
                                key={chip.prefix}
                                type="button"
                                onClick={() => insertPrefix(chip.prefix)}
                                style={{
                                    padding: '2px 7px',
                                    borderRadius: '6px',
                                    fontSize: '0.69rem',
                                    fontFamily: 'monospace',
                                    background: 'var(--glass-highlight)',
                                    border: '1px solid var(--border-subtle)',
                                    color: 'var(--text-secondary)',
                                    cursor: 'pointer'
                                }}
                                title={`Filter specifically by ${chip.label.replace(':', '')}`}
                            >
                                {chip.label}
                            </button>
                        ))}
                    </div>

                    {/* Interactive Parameter Filters: Company Dropdown + Modality + Stage Pills */}
                    <div style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                        marginTop: '10px',
                        paddingTop: '10px',
                        borderTop: '1px solid var(--border-subtle)'
                    }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            {/* Company Selector */}
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: '1 1 180px' }}>
                                <Building2 size={14} color="var(--accent-primary)" aria-hidden="true" />
                                <label htmlFor="global-search-company-select" className="sr-only">Filter by Company</label>
                                <select
                                    id="global-search-company-select"
                                    value={companyFilter}
                                    onChange={(e) => {
                                        setCompanyFilter(e.target.value);
                                        setSelectedIndex(0);
                                    }}
                                    style={{
                                        padding: '5px 10px',
                                        fontSize: '0.78rem',
                                        borderRadius: '8px',
                                        background: 'var(--bg-panel)',
                                        border: companyFilter !== 'all' ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                                        color: 'var(--text-primary)',
                                        fontWeight: companyFilter !== 'all' ? 700 : 500,
                                        width: '100%'
                                    }}
                                >
                                    <option value="all">All Companies ({facets.companies.length})</option>
                                    {facets.companies.map(c => (
                                        <option key={c.key} value={c.name}>
                                            {c.name} ({c.count})
                                        </option>
                                    ))}
                                </select>
                            </div>

                            {/* Location / Modality Selector */}
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: '1 1 140px' }}>
                                <MapPin size={14} color="var(--accent-primary)" aria-hidden="true" />
                                <label htmlFor="global-search-location-select" className="sr-only">Filter by Location or Modality</label>
                                <select
                                    id="global-search-location-select"
                                    value={locationFilter}
                                    onChange={(e) => {
                                        setLocationFilter(e.target.value);
                                        setSelectedIndex(0);
                                    }}
                                    style={{
                                        padding: '5px 10px',
                                        fontSize: '0.78rem',
                                        borderRadius: '8px',
                                        background: 'var(--bg-panel)',
                                        border: locationFilter !== 'all' ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                                        color: 'var(--text-primary)',
                                        fontWeight: locationFilter !== 'all' ? 700 : 500,
                                        width: '100%'
                                    }}
                                >
                                    {LOCATION_OPTIONS.map(loc => (
                                        <option key={loc.id} value={loc.id}>{loc.label}</option>
                                    ))}
                                    {facets.locations.length > 0 && (
                                        <optgroup label="Saved Locations">
                                            {facets.locations.slice(0, 15).map(l => (
                                                <option key={l.key} value={l.name}>
                                                    {l.name} ({l.count})
                                                </option>
                                            ))}
                                        </optgroup>
                                    )}
                                </select>
                            </div>

                            {/* Sort Order Selector */}
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: '1 1 140px' }}>
                                <ArrowUpDown size={14} color="var(--accent-primary)" aria-hidden="true" />
                                <label htmlFor="global-search-sort-select" className="sr-only">Sort Results By</label>
                                <select
                                    id="global-search-sort-select"
                                    value={sortBy}
                                    onChange={(e) => {
                                        setSortBy(e.target.value);
                                        setSelectedIndex(0);
                                    }}
                                    style={{
                                        padding: '5px 10px',
                                        fontSize: '0.78rem',
                                        borderRadius: '8px',
                                        background: 'var(--bg-panel)',
                                        border: sortBy !== 'recent' ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                                        color: 'var(--text-primary)',
                                        fontWeight: sortBy !== 'recent' ? 700 : 500,
                                        width: '100%'
                                    }}
                                >
                                    {SORT_OPTIONS.map(opt => (
                                        <option key={opt.id} value={opt.id}>{opt.label}</option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        {/* Top Companies Quick-Filter Strip */}
                        {facets.companies.length > 0 && (
                            <div
                                className="hide-scrollbar"
                                style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '5px',
                                    overflowX: 'auto',
                                    paddingBottom: '2px'
                                }}
                            >
                                <span style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', fontWeight: 600, flexShrink: 0 }}>
                                    Companies:
                                </span>
                                {facets.companies.slice(0, 10).map(comp => {
                                    const active = companyFilter.toLowerCase() === comp.key;
                                    return (
                                        <button
                                            key={comp.key}
                                            type="button"
                                            aria-pressed={active}
                                            onClick={() => {
                                                setCompanyFilter(active ? 'all' : comp.name);
                                                setSelectedIndex(0);
                                            }}
                                            style={{
                                                padding: '3px 9px',
                                                borderRadius: '999px',
                                                fontSize: '0.72rem',
                                                fontWeight: active ? 700 : 500,
                                                background: active ? 'rgba(107, 126, 103, 0.22)' : 'var(--bg-panel)',
                                                border: active ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                                                color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                                                cursor: 'pointer',
                                                whiteSpace: 'nowrap',
                                                flexShrink: 0,
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: '4px'
                                            }}
                                        >
                                            <span>{comp.name}</span>
                                            <span style={{ opacity: 0.75, fontSize: '0.67rem' }}>({comp.count})</span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}

                        {/* Stage Filter Strip */}
                        <div
                            className="hide-scrollbar"
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '5px',
                                overflowX: 'auto',
                                paddingBottom: '2px'
                            }}
                        >
                            {STAGE_OPTIONS.map(st => {
                                const active = stageFilter === st.id;
                                return (
                                    <button
                                        key={st.id}
                                        type="button"
                                        aria-pressed={active}
                                        onClick={() => {
                                            setStageFilter(active && st.id !== 'all' ? 'all' : st.id);
                                            setSelectedIndex(0);
                                        }}
                                        style={{
                                            padding: '3px 9px',
                                            borderRadius: '999px',
                                            fontSize: '0.72rem',
                                            fontWeight: active ? 700 : 500,
                                            background: active ? 'rgba(107, 126, 103, 0.22)' : 'var(--bg-panel)',
                                            border: active ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                                            color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                                            cursor: 'pointer',
                                            whiteSpace: 'nowrap',
                                            flexShrink: 0,
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: '5px'
                                        }}
                                    >
                                        {st.dot && (
                                            <span
                                                aria-hidden="true"
                                                style={{
                                                    width: '6px',
                                                    height: '6px',
                                                    borderRadius: '50%',
                                                    background: st.dot
                                                }}
                                            />
                                        )}
                                        <span>{st.label}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </div>

                {/* Results List */}
                <div
                    role="region"
                    aria-label="Matching roles"
                    style={{
                        flex: 1,
                        overflowY: 'auto',
                        padding: '10px 14px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px'
                    }}
                >
                    {results.length === 0 ? (
                        <div style={{
                            padding: '36px 20px',
                            textAlign: 'center',
                            color: 'var(--text-secondary)'
                        }}>
                            <p style={{ fontSize: '0.92rem', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>
                                No matching roles found
                            </p>
                            <p style={{ fontSize: '0.8rem' }}>
                                Try searching by company name, role title, location, salary, or clearing active filters.
                            </p>
                            {trashMatchCount > 0 && (
                                <p style={{ fontSize: '0.78rem', color: 'var(--warning)', marginTop: '8px', fontWeight: 500 }}>
                                    Found {trashMatchCount} matching {trashMatchCount === 1 ? 'role' : 'roles'} in Trash. Clear search and check the Deleted column on the Board to restore.
                                </p>
                            )}
                        </div>
                    ) : (
                        results.slice(0, 50).map(({ job, matchedFields }, idx) => {
                            const isSelected = idx === safeSelectedIndex;
                            const roleTitle = job.role || job.title || 'Untitled Role';
                            const companyName = job.company || 'Unknown Company';
                            const stageLabel = STAGE_LABELS[job.status] || job.status || 'Wishlist';
                            const stageMeta = STAGE_OPTIONS.find(s => s.id === job.status);
                            const rawJobUrl = job.url || job.link;
                            const safeJobUrl = rawJobUrl ? sanitizeUrl(rawJobUrl) : '';
                            const relativeDate = formatRelativeSearchDate(job, nowMs);
                            const isOutsideActiveCycle = selectedCycleId !== 'all' && !(
                                job.id ? activeCycleJobIds.has(job.id) : jobs.includes(job)
                            );
                            const outsideCycleNumber = isOutsideActiveCycle
                                ? resolveJobCycleNumber(job, resolvedCycles, cycleNumberById)
                                : null;
                            const matchSnippet = extractMatchSnippet(job, query, matchedFields);

                            return (
                                <div
                                    key={job.id}
                                    onClick={() => handleViewOnBoard(job)}
                                    onMouseEnter={() => setSelectedIndex(idx)}
                                    style={{
                                        padding: '10px 12px',
                                        borderRadius: '12px',
                                        background: isSelected ? 'rgba(107, 126, 103, 0.16)' : 'var(--bg-card)',
                                        border: isSelected ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        gap: '12px',
                                        cursor: 'pointer',
                                        transition: 'background-color 0.12s ease, border-color 0.12s ease'
                                    }}
                                >
                                    <div style={{ minWidth: 0, flex: 1 }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                            <span style={{
                                                fontSize: '0.9rem',
                                                fontWeight: 700,
                                                color: 'var(--text-primary)',
                                                overflow: 'hidden',
                                                textOverflow: 'ellipsis',
                                                whiteSpace: 'nowrap'
                                            }}>
                                                {renderHighlightedText(roleTitle, highlightTokens.role)}
                                            </span>
                                            <span style={{
                                                fontSize: '0.7rem',
                                                fontWeight: 700,
                                                padding: '2px 8px',
                                                borderRadius: '999px',
                                                background: 'var(--bg-panel)',
                                                border: '1px solid var(--border-subtle)',
                                                color: 'var(--text-primary)',
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: '5px'
                                            }}>
                                                <span
                                                    aria-hidden="true"
                                                    style={{
                                                        width: '6px',
                                                        height: '6px',
                                                        borderRadius: '50%',
                                                        background: stageMeta?.dot || '#9DA7AE'
                                                    }}
                                                />
                                                {stageLabel}
                                            </span>
                                            {isOutsideActiveCycle && outsideCycleNumber && (
                                                <span
                                                    title={`From Search Cycle #${outsideCycleNumber}`}
                                                    style={{
                                                        fontSize: '0.68rem',
                                                        fontWeight: 700,
                                                        padding: '2px 7px',
                                                        borderRadius: '999px',
                                                        background: 'rgba(212, 163, 115, 0.16)',
                                                        border: '1px solid rgba(212, 163, 115, 0.42)',
                                                        color: 'var(--warning)',
                                                        whiteSpace: 'nowrap'
                                                    }}
                                                >
                                                    Cycle #{outsideCycleNumber}
                                                </span>
                                            )}
                                        </div>

                                        <div style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '10px',
                                            flexWrap: 'wrap',
                                            marginTop: '4px',
                                            fontSize: '0.78rem',
                                            color: 'var(--text-secondary)'
                                        }}>
                                            <span style={{
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: '4px',
                                                fontWeight: 600,
                                                color: 'var(--accent-primary)'
                                            }}>
                                                <Building2 size={12} aria-hidden="true" />
                                                {renderHighlightedText(companyName, highlightTokens.company)}
                                            </span>

                                            {job.location && (
                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                                                    <MapPin size={12} aria-hidden="true" />
                                                    {renderHighlightedText(job.location, highlightTokens.location)}
                                                </span>
                                            )}

                                            {job.salary && (
                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', color: 'var(--success)' }}>
                                                    <DollarSign size={12} aria-hidden="true" />
                                                    {renderHighlightedText(job.salary, highlightTokens.salary)}
                                                </span>
                                            )}

                                            {(job.resumeName || job.resumeUrl) && (
                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                                                    <FileText size={12} aria-hidden="true" />
                                                    {renderHighlightedText(job.resumeName || 'Resume linked', highlightTokens.resume)}
                                                </span>
                                            )}

                                            {relativeDate && (
                                                <span
                                                    title="Last activity"
                                                    style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}
                                                >
                                                    <Clock size={12} aria-hidden="true" />
                                                    {relativeDate}
                                                </span>
                                            )}

                                            {matchedFields.length > 0 && (
                                                <span style={{
                                                    fontSize: '0.67rem',
                                                    padding: '1px 6px',
                                                    borderRadius: '6px',
                                                    background: 'rgba(107, 126, 103, 0.14)',
                                                    color: 'var(--text-secondary)'
                                                }}>
                                                    Matched: {matchedFields.join(', ')}
                                                </span>
                                            )}
                                        </div>

                                        {matchSnippet && (
                                            <p
                                                style={{
                                                    margin: '6px 0 0',
                                                    padding: '5px 8px',
                                                    borderRadius: '8px',
                                                    background: 'var(--bg-panel)',
                                                    borderLeft: '2px solid var(--accent-primary)',
                                                    fontSize: '0.75rem',
                                                    lineHeight: 1.4,
                                                    color: 'var(--text-secondary)',
                                                    overflow: 'hidden',
                                                    display: '-webkit-box',
                                                    WebkitLineClamp: 2,
                                                    WebkitBoxOrient: 'vertical'
                                                }}
                                            >
                                                <span style={{ fontWeight: 700, color: 'var(--text-primary)', marginRight: '5px' }}>
                                                    {matchSnippet.field === 'description' ? 'JD:' : 'Notes:'}
                                                </span>
                                                {renderHighlightedText(
                                                    matchSnippet.text,
                                                    highlightTokens[matchSnippet.field] || parsedQuery.textTokens
                                                )}
                                            </p>
                                        )}
                                    </div>

                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                                        <button
                                            type="button"
                                            onClick={(e) => handleEditJob(job, e)}
                                            title="Edit role details"
                                            aria-label={`Edit ${roleTitle} at ${companyName}`}
                                            style={{
                                                padding: '6px 8px',
                                                borderRadius: '8px',
                                                background: 'var(--bg-panel)',
                                                border: '1px solid var(--border-subtle)',
                                                color: 'var(--text-secondary)',
                                                fontSize: '0.73rem',
                                                fontWeight: 600,
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: '4px',
                                                cursor: 'pointer'
                                            }}
                                        >
                                            <Pencil size={12} />
                                            <span>Edit</span>
                                        </button>

                                        {safeJobUrl && (
                                            <a
                                                href={safeJobUrl}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                onClick={(e) => e.stopPropagation()}
                                                title="Open original job posting"
                                                aria-label={`Open job posting for ${roleTitle} at ${companyName}`}
                                                style={{
                                                    padding: '6px 8px',
                                                    borderRadius: '8px',
                                                    background: 'var(--bg-panel)',
                                                    border: '1px solid var(--border-subtle)',
                                                    color: 'var(--text-secondary)',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center'
                                                }}
                                            >
                                                <ExternalLink size={12} />
                                            </a>
                                        )}

                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                handleViewOnBoard(job);
                                            }}
                                            title="Locate role on Board"
                                            style={{
                                                padding: '6px 10px',
                                                borderRadius: '8px',
                                                background: 'var(--accent-primary)',
                                                color: '#fff',
                                                fontSize: '0.73rem',
                                                fontWeight: 700,
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: '4px',
                                                cursor: 'pointer'
                                            }}
                                        >
                                            <span>Board</span>
                                            <ArrowUpRight size={12} />
                                        </button>
                                    </div>
                                </div>
                            );
                        })
                    )}
                </div>

                {/* Modal Footer: Keyboard hints + Apply filter to Board */}
                <div style={{
                    padding: '10px 16px',
                    borderTop: '1px solid var(--border-subtle)',
                    background: 'var(--bg-card)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '8px',
                    fontSize: '0.74rem',
                    color: 'var(--text-secondary)'
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                            <CornerDownLeft size={12} /> Jump to role
                        </span>
                        <span>↑↓ Navigate</span>
                        <span>Esc Close</span>
                    </div>

                    <button
                        type="button"
                        onClick={handleApplyFilterToBoard}
                        style={{
                            padding: '6px 12px',
                            borderRadius: '8px',
                            background: 'rgba(107, 126, 103, 0.18)',
                            border: '1px solid var(--accent-primary)',
                            color: 'var(--text-primary)',
                            fontSize: '0.75rem',
                            fontWeight: 700,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            cursor: 'pointer'
                        }}
                    >
                        <Filter size={12} color="var(--accent-primary)" />
                        <span>Filter Board with Current Search</span>
                    </button>
                </div>
            </div>
        </dialog>
    );
}
