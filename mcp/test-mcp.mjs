import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
process.env.NOVUJOBS_USER_ID ||= 'test_user_123';

test('NovuJobs MCP Server Protocol Test Suite', async (t) => {
    const serverPath = resolve(__dirname, 'server.js');

    await t.test('1. Server starts and answers MCP initialize handshake', async () => {
        const child = spawn(process.execPath, [serverPath], {
            env: {
                ...process.env,
                NOVUJOBS_USER_ID: 'test_user_123',
                FIREBASE_PROJECT_ID: 'jobhelper-c3cd7'
            },
            stdio: ['pipe', 'pipe', 'pipe']
        });

        const responses = [];
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
            const lines = chunk.trim().split('\n');
            for (const line of lines) {
                if (line.trim()) {
                    try {
                        responses.push(JSON.parse(line.trim()));
                    } catch {
                        // ignore
                    }
                }
            }
        });

        // Send initialize
        const initReq = JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
                protocolVersion: '2024-11-05',
                capabilities: {},
                clientInfo: { name: 'test-client', version: '1.0.0' }
            }
        }) + '\n';

        child.stdin.write(initReq);

        await new Promise(r => setTimeout(r, 600));

        const initRes = responses.find(r => r.id === 1);
        assert.ok(initRes, 'Expected response for id: 1');
        assert.equal(initRes.result.serverInfo.name, 'novujobs-mcp-server');
        assert.equal(initRes.result.protocolVersion, '2024-11-05');
        assert.ok(initRes.result.capabilities.tools);

        // Send tools/list
        const toolsReq = JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/list',
            params: {}
        }) + '\n';

        child.stdin.write(toolsReq);

        await new Promise(r => setTimeout(r, 600));

        const toolsRes = responses.find(r => r.id === 2);
        assert.ok(toolsRes, 'Expected response for id: 2');
        assert.ok(Array.isArray(toolsRes.result.tools));
        
        const toolNames = toolsRes.result.tools.map(t => t.name);
        assert.ok(toolNames.includes('novujobs_get_pipeline_summary'));
        assert.ok(toolNames.includes('novujobs_list_jobs'));
        assert.ok(toolNames.includes('novujobs_search_jobs'));
        assert.ok(toolNames.includes('novujobs_add_job'));
        assert.ok(toolNames.includes('novujobs_update_job'));
        assert.ok(toolNames.includes('novujobs_log_follow_up'));

        child.kill();
    });

    await t.test('2. Server handles ping message gracefully', async () => {
        const child = spawn(process.execPath, [serverPath], {
            env: {
                ...process.env,
                NOVUJOBS_USER_ID: 'test_user_123'
            },
            stdio: ['pipe', 'pipe', 'pipe']
        });

        const responses = [];
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
            const lines = chunk.trim().split('\n');
            for (const line of lines) {
                if (line.trim()) {
                    try {
                        responses.push(JSON.parse(line.trim()));
                    } catch {}
                }
            }
        });

        const pingReq = JSON.stringify({
            jsonrpc: '2.0',
            id: 99,
            method: 'ping'
        }) + '\n';

        child.stdin.write(pingReq);
        await new Promise(r => setTimeout(r, 500));

        const pingRes = responses.find(r => r.id === 99);
        assert.ok(pingRes);
        assert.deepEqual(pingRes.result, {});

        child.kill();
    });

    await t.test('3. Firestore REST value serializer handles nested followUps correctly', async () => {
        const { JobDatabase } = await import('./server.js');
        const dbInstance = new JobDatabase();

        const rawData = {
            company: 'Anthropic',
            role: 'Research Engineer',
            status: 'interviewing',
            salary: '$220,000',
            active: true,
            attempts: 3,
            followUps: [
                {
                    id: 'fu_1700000001',
                    date: '2026-11-09T18:00:00Z',
                    channel: 'email',
                    note: 'Followed up with recruiter Sarah'
                },
                {
                    id: 'fu_1700000002',
                    date: '2026-11-10T09:30:00Z',
                    channel: 'linkedin',
                    note: 'Sent portfolio link'
                }
            ]
        };

        const restFields = dbInstance.formatRestFields(rawData);

        // Verify string and primitives
        assert.equal(restFields.company.stringValue, 'Anthropic');
        assert.equal(restFields.active.booleanValue, true);
        assert.equal(restFields.attempts.integerValue, '3');

        // Verify array of maps is properly structured, NOT stringified as "[object Object]"
        assert.ok(restFields.followUps.arrayValue, 'followUps should have arrayValue');
        assert.equal(restFields.followUps.arrayValue.values.length, 2);

        const firstItem = restFields.followUps.arrayValue.values[0];
        assert.ok(firstItem.mapValue, 'Array item should be a mapValue, not stringValue');
        assert.equal(firstItem.mapValue.fields.channel.stringValue, 'email');
        assert.equal(firstItem.mapValue.fields.note.stringValue, 'Followed up with recruiter Sarah');

        // Now test round-trip parsing back into clean JS object
        const mockDoc = {
            name: 'projects/jobhelper-c3cd7/databases/(default)/documents/users/test_user/jobs/job_test_123',
            fields: restFields
        };

        const parsed = dbInstance.parseRestDocument(mockDoc);
        assert.equal(parsed.id, 'job_test_123');
        assert.equal(parsed.company, 'Anthropic');
        assert.equal(parsed.active, true);
        assert.equal(parsed.attempts, 3);
        assert.equal(parsed.followUps.length, 2);
        assert.equal(parsed.followUps[0].channel, 'email');
        assert.equal(parsed.followUps[0].note, 'Followed up with recruiter Sarah');
        assert.equal(parsed.followUps[1].channel, 'linkedin');
    });

    await t.test('4. Path traversal jobId values are rejected before Firestore requests', async () => {
        const { assertValidDocId, handleToolCall } = await import('./server.js');
        assert.equal(assertValidDocId('job_valid-123'), 'job_valid-123');
        assert.throws(() => assertValidDocId('../other'), /Invalid jobId/);
        assert.throws(() => assertValidDocId('folder/doc'), /Invalid jobId/);

        await assert.rejects(
            handleToolCall('novujobs_get_job', { jobId: '../secret_doc' }),
            /Invalid jobId/
        );
        await assert.rejects(
            handleToolCall('novujobs_update_job', { jobId: 'bad/id', status: 'applied' }),
            /Invalid jobId/
        );
    });

    await t.test('5. URL sanitization, single-doc lookup, and newest-first follow-up ordering', async () => {
        const { sanitizeJobUrl, handleToolCall } = await import('./server.js');
        assert.equal(sanitizeJobUrl('https://jobs.example.com/123'), 'https://jobs.example.com/123');
        assert.equal(sanitizeJobUrl('javascript:alert(1)'), '');
        assert.equal(sanitizeJobUrl('data:text/html,<script>'), '');
        assert.equal(sanitizeJobUrl('vbscript:msgbox'), '');
        assert.equal(sanitizeJobUrl('\x00javascript:alert(1)'), '');

        const originalFetch = global.fetch;
        const calls = [];
        global.fetch = async (url, init = {}) => {
            calls.push({ url: String(url), method: init.method || 'GET', body: init.body });
            if ((init.method || 'GET') === 'GET') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        name: 'projects/jobhelper-c3cd7/databases/(default)/documents/users/test_user_123/jobs/job_single_1',
                        updateTime: '2026-11-02T00:00:00.000001Z',
                        fields: {
                            company: { stringValue: 'OpenAI' },
                            role: { stringValue: 'Engineer' },
                            status: { stringValue: 'interviewing' },
                            followUps: {
                                arrayValue: {
                                    values: [
                                        {
                                            mapValue: {
                                                fields: {
                                                    id: { stringValue: 'fu_older' },
                                                    date: { stringValue: '2026-11-01T10:00:00.000Z' },
                                                    channel: { stringValue: 'email' },
                                                    note: { stringValue: 'Older follow-up' }
                                                }
                                            }
                                        }
                                    ]
                                }
                            }
                        }
                    })
                };
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({})
            };
        };

        try {
            const job = await handleToolCall('novujobs_get_job', { jobId: 'job_single_1' });
            assert.equal(job.id, 'job_single_1');
            assert.ok(calls[0].url.endsWith('/jobs/job_single_1'));

            const fuRes = await handleToolCall('novujobs_log_follow_up', {
                jobId: 'job_single_1',
                channel: 'linkedin',
                note: 'Newest follow-up'
            });
            assert.equal(fuRes.success, true);
            assert.ok(fuRes.followUp.createdAt);

            const patchCall = calls.find(c => c.method === 'PATCH');
            assert.ok(patchCall, 'Expected PATCH request');
            assert.equal(new URL(patchCall.url).searchParams.get('currentDocument.updateTime'), '2026-11-02T00:00:00.000001Z');
            assert.equal(calls.filter(c => c.method === 'GET').length, 2, 'Use the same snapshot for ordering and the write');
            assert.ok(patchCall.url.includes('updateMask.fieldPaths=lastInteraction'));
            const patchBody = JSON.parse(patchCall.body);
            const followUpValues = patchBody.fields.followUps.arrayValue.values;
            assert.equal(followUpValues.length, 2);
            assert.equal(followUpValues[0].mapValue.fields.note.stringValue, 'Newest follow-up');
            assert.equal(followUpValues[1].mapValue.fields.note.stringValue, 'Older follow-up');
        } finally {
            global.fetch = originalFetch;
        }
    });
});

test('MCP edits refuse missing, deleted, unversioned and concurrently changed jobs without an upsert', async t => {
    const { handleToolCall } = await import('./server.js');
    const edits = [];
    let state = 'missing';
    const version = '2026-02-01T09:00:00.010203Z';
    t.mock.method(global, 'fetch', async (url, options) => {
        if (options.method === 'PATCH') {
            edits.push({ url: new URL(url), fields: JSON.parse(options.body).fields });
            return new Response('', { status: 409 });
        }
        if (state === 'missing') return new Response('', { status: 404 });
        return Response.json({
            name: 'jobs/fixture', updateTime: state === 'unversioned' ? undefined : version,
            fields: { id: { stringValue: 'stale-field' }, status: { stringValue: state } }
        });
    });
    const change = () => handleToolCall('novujobs_update_job', {jobId: 'fixture', status: 'rejected'});
    for (const input of ['missing', 'deleted', 'unversioned']) {
        state = input;
        await assert.rejects(change(), /missing|deleted|version unavailable/i);
    }
    assert.equal(edits.length, 0);
    state = 'interviewing';
    await assert.rejects(change(), /changed or disappeared/);
    assert.equal(edits.length, 1);
    assert.equal(edits[0].url.searchParams.get('currentDocument.updateTime'), version);
    assert.equal(edits[0].fields.previousStatus.stringValue, 'interviewing');
    assert.equal(edits[0].fields.appliedAt, undefined);
});

test('Admin edits use an existing snapshot version and preserve tracking dates across stage changes', async () => {
    const { JobDatabase } = await import('./server.js');
    const instance = new JobDatabase();
    await instance.initPromise;
    const version = { seconds: 42, nanoseconds: 1000 };
    let row = { status: 'wishlist' };
    const edits = [];
    instance.db = {
        collection() { return this; },
        doc() { return this; },
        async get() { return { exists: true, id: 'fixture', data: () => row, updateTime: version }; },
        async update(data, precondition) {
            assert.equal(precondition.lastUpdateTime, version);
            edits.push(data);
            row = { ...row, ...data };
        }
    };
    const setStatus = status => instance.updateJob('fixture', { status });
    const applied = await setStatus('applied');
    assert.equal(applied.previousStatus, 'wishlist');
    assert.equal(applied.appliedAt, applied.updatedAt);
    await setStatus('screening');
    await setStatus('archived');
    assert.equal(row.previousStatus, 'screening');
    assert.equal(row.archivedAt, row.updatedAt);
    await setStatus('archived');
    assert.equal(row.previousStatus, 'screening');
    await setStatus('interviewing');
    assert.equal(row.archivedAt, null);
    assert.equal(row.appliedAt, applied.appliedAt);
    assert.ok(edits.slice(1).every(edit => !('appliedAt' in edit)));
});

test('a repeated known posting stops before the MCP write', async () => {
    const { JobDatabase } = await import('./server.js');
    const instance = new JobDatabase();
    await instance.initPromise;
    instance.db = null;
    const posting = 'https://job-boards.greenhouse.io/example/jobs/790001';
    instance.fetchAllJobs = async () => [{url: posting, status:'archived'}];
    let writes = 0;
    instance.restCreateJob = async (id, job) => { writes++; return job; };
    await assert.rejects(instance.addJob({url:posting+'?ref=abc'}), {code:'DUPLICATE_REQUISITION'});
    assert.equal(writes, 0);
    await instance.addJob({url:posting+'2'});
    assert.equal(writes, 1);
});


test('new MCP roles use date-based cycle membership and preserve On Hold', async () => {
    const { JobDatabase } = await import('./server.js');
    const { filterJobsByCycle } = await import('../src/lib/cycle-utils.js');
    const instance = new JobDatabase();
    await instance.initPromise;
    instance.db = null;
    instance.restCreateJob = async (id, job) => job;
    const result = await instance.addJob({company:'Example',role:'Analyst',status:'on_hold'});
    assert.equal(result.status, 'on_hold');
    assert.equal(result.cycleId, undefined);
    assert.equal(filterJobsByCycle([result], [], 'active').length,1);
    await assert.rejects(instance.addJob({status:'invalid'}), /Invalid application status/);
    assert.equal((await instance.addJob({cycleId:'example'})).cycleId, 'example');
});

test('pipeline summary counts every supported stage and preserves nondeleted board totals', async t => {
    const { db, handleToolCall } = await import('./server.js');
    const stages = ['applied', 'screening', 'interviewing', 'offer', 'accepted', 'on_hold', 'on_hold', 'wishlist', 'archived', 'rejected', 'deleted'];
    t.mock.method(db, 'fetchAllJobs', async () => stages.map(status => ({ status })));
    const summary = await handleToolCall('novujobs_get_pipeline_summary', {});
    assert.deepEqual(summary.pipelineStages, {
        applied: 1, screening: 1, interviewing: 1, offer: 1, accepted: 1, on_hold: 2,
        wishlist: 1, archived: 1, rejected: 1
    });
    assert.equal(summary.totalActiveApplications, 10);
    assert.equal(Object.values(summary.pipelineStages).reduce((a, b) => a + b, 0), 10);
});

test('empty pipeline still includes On Hold at zero', async t => {
    const { db, handleToolCall } = await import('./server.js');
    t.mock.method(db, 'fetchAllJobs', async () => []);
    const summary = await handleToolCall('novujobs_get_pipeline_summary', {});
    assert.equal(summary.pipelineStages.on_hold, 0);
    assert.equal(summary.totalActiveApplications, 0);
});
