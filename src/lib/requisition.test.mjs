import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertNewRequisition, requisitionKey, withoutArchivedRetries} from './requisition.js';
import {calculateGoalProgress} from './goal-tracker.js';
import {filterJobsForSankey} from './sankey-utils.js';
import {useAppStore} from './store.js';

const url = 'https://job-boards.greenhouse.io/example/jobs/123456';
const now = new Date(2026, 11, 14, 10, 0);
const row = {id:'1', url, company:'Example', role:'Analyst', status:'applied', cycleId:'c', appliedAt:now.toISOString()};
const retry = {...row, id:'2', url:'https://boards.greenhouse.io/example/jobs/123456/?source=abc#form',
    status:'archived', previousStatus:'applied', appliedAt:new Date(+now+15000).toISOString()};

test('aliases and tracking parameters do not hide the same posting', () => {
    for (const status of ['applied','rejected','interviewing','archived','wishlist']) {
        assert.throws(()=>assertNewRequisition([{...row,status}],retry.url),{code:'DUPLICATE_REQUISITION'});
    }
    assert.doesNotThrow(()=>assertNewRequisition([{...row,status:'deleted'}],retry.url));
    for (const other of [url+'1',url.replace('example','second')]) assert.doesNotThrow(()=>assertNewRequisition([row],other));
});
test('shared job boards, generic URLs and unknown hosts remain independent',()=>{
    for (const input of [null,'','invalid','https://boards.greenhouse.io/example/jobs','https://example.org/jobs/123456',
        url.replace('io/','io.example.net/'),url.replace('123456','open'),'https://jobs.lever.co/company/apply']) {
        assert.equal(requisitionKey(input),null);
    }
});
test('known direct applicant tracking links accept equivalent form paths',()=>{
    for (const host of ['jobs.lever.co','jobs.ashbyhq.com']) {
        const link='https://'+host+'/example/12345678-1234-1234-1234-123456789012';
        assert.equal(requisitionKey(link),requisitionKey(link+'/apply?campaign=test'));
        assert.ok(requisitionKey(link));
        assert.notEqual(requisitionKey(link),requisitionKey(link.replace('example','other')));
    }
});
test('an archived retry counts once for daily goals and the funnel, retaining both records',()=>{
    for (const rows of [[row,retry],[retry,row]]) {
        assert.deepEqual(withoutArchivedRetries(rows),[row]);
        assert.equal(calculateGoalProgress(rows,{cadence:'daily',target:5},now).todayCount,1);
        assert.equal(filterJobsForSankey(rows).length,1);
        assert.equal(rows.length,2);
    }
});
test('never fold ambiguous, later, separate-cycle, progressed or unrelated records',()=>{
    for (const patch of [{url:url+'9'},{cycleId:'previous'},{appliedAt:null},{appliedAt:'invalid'},
        {appliedAt:new Date(+now+600001).toISOString()},{previousStatus:'interviewing'},{status:'applied'}]) {
        const jobs=[row,{...retry,...patch}];
        assert.deepEqual(withoutArchivedRetries(jobs),jobs);
    }
    assert.deepEqual(withoutArchivedRetries([retry]),[retry]);
});
test('repeat save fails before a local card is created, separate requisition succeeds',()=>{
    useAppStore.setState({jobs:[row],cycles:[],currentUserId:'fixture'});
    assert.throws(()=>useAppStore.getState().addJob({...row,url:retry.url}),{code:'DUPLICATE_REQUISITION'});
    assert.equal(useAppStore.getState().jobs.length,1);
    useAppStore.getState().addJob({...row,url:url+'7'});
    assert.equal(useAppStore.getState().jobs.length,2);
});

test('editing a URL cannot merge two postings or prevent maintenance of legacy retries', () => {
    const other = {...row, id: '3', url: url + '9'};
    const jobs = [row, retry, other];
    useAppStore.setState({jobs, cycles: [], currentUserId: 'fixture'});
    const { updateJob } = useAppStore.getState();
    assert.throws(() => updateJob('3', {url: retry.url, status: 'accepted'}), {code: 'DUPLICATE_REQUISITION'});
    assert.equal(useAppStore.getState().jobs, jobs);
    assert.equal(useAppStore.getState().cycles.length, 0);
    updateJob('1', {url: retry.url, notes: 'Same posting, new tracking query'});
    updateJob('3', {url: url + '8'});
    assert.equal(useAppStore.getState().jobs[0].url, retry.url);
    assert.equal(useAppStore.getState().jobs[2].url, url + '8');
});


test('unassigned cycles and a rejected bookmark cannot hide archived submissions', () => {
    const unknown = [{...row, cycleId: null}, {...retry, cycleId: null}];
    assert.deepEqual(withoutArchivedRetries(unknown),unknown);
    const saved = {...row, status:'rejected', previousStatus:'wishlist', createdAt:row.appliedAt, appliedAt:null};
    assert.deepEqual(withoutArchivedRetries([saved,retry]),[saved,retry]);
    assert.equal(calculateGoalProgress([saved,retry],{cadence:'daily',target:5},now).todayJobs[0].id, retry.id);
});

test('old placeholder cycles fall back to dates only if the cycle does not exist', async () => {
    const {filterJobsByCycle} = await import('./cycle-utils.js');
    const placeholder = {...row,cycleId:'cycle_1'};
    const cycles = [{cycleNumber:1,id:'old',startedAt:'2026-01-01',endedAt:'2026-02-01',status:'completed'},
                    {cycleNumber:2,id:'current',startedAt:'2026-02-02',status:'active'}];
    assert.equal(filterJobsByCycle([placeholder],cycles,'active').length,1);
    cycles[0].id = 'cycle_1';
    assert.equal(filterJobsByCycle([placeholder],cycles,'active').length,0);
});
