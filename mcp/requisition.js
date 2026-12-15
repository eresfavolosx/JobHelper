// Use only direct, stable posting IDs. A company page or shared role name is ambiguous.
export function requisitionKey(value) {
    if (typeof value !== 'string' || !value) return null;
    let url;
    try { url = new URL(value); } catch { return null; }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return null;
    const { hostname, pathname } = url;
    const greenhouse = /^(?:job-boards|boards)\.greenhouse\.io$/;
    if (greenhouse.test(hostname)) {
        const match = pathname.match(/^\/([a-zA-Z0-9_-]+)\/jobs\/(\d+)\/?$/);
        if (match) return 'greenhouse/' + match[1].toLowerCase() + '/' + match[2];
    }
    if (['jobs.ashbyhq.com', 'jobs.lever.co'].includes(hostname)) {
        const match = pathname.match(/^\/([a-z\d_-]+)\/([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})(?:\/(?:application|apply))?\/?$/i);
        if (match) return [hostname, match[1], match[2]].join('/').toLowerCase();
    }
    return null;
}

export function assertNewRequisition(jobs, url) {
    const key = requisitionKey(url);
    if (!key) return;
    const prior = jobs.find(job => job && job.status !== 'deleted' && requisitionKey(job.url) === key);
    if (prior) {
        const error = new Error('This posting is already on your board (' + prior.status + '). Search by company and review the existing card before adding another application.');
        error.code = 'DUPLICATE_REQUISITION';
        throw error;
    }
}

// Omit an archived retry from metrics only when an independent, non-archived
// submission exists in the same cycle for that posting within ten minutes.
// Never rewrite history, discard a distinct stage, or hide cards from the board.
export function withoutArchivedRetries(jobs) {
    const times = new Map();
    function key(job) {
        const id = requisitionKey(job.url);
        if (!id || !job.cycleId) return null;
        return JSON.stringify([job.cycleId, id]);
    }
    function submitted(job) {
        const t = job.appliedAt || job.createdAt || job.dateAdded;
        return typeof t?.toDate === 'function' ? t.toDate().getTime() : t ? new Date(t).getTime() : NaN;
    }
    for (const job of jobs) {
        if (!job?.status || ['archived', 'wishlist', 'deleted'].includes(job.status)) continue;
        if (job.status === 'rejected' && job.previousStatus === 'wishlist' && !job.appliedAt) continue;
        const k = key(job);
        if (!k) continue;
        if (!times.has(k)) times.set(k, []);
        times.get(k).push(submitted(job));
    }
    return jobs.filter(job => {
        if (job?.status !== 'archived' || job.previousStatus !== 'applied') return true;
        const active = times.get(key(job));
        return !active?.some(ms => Math.abs(ms - submitted(job)) <= 600000);
    });
}
