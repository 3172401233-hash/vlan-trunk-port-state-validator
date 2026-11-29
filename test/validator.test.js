import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runScenario } from '../src/validator.js';

const twoSwitch = (aCfg = {}, bCfg = {}) => ({
  switches: [
    { name: 'A', priority: 4096, ports: { g1: { nativeVlan: 1, allowedVlans: '1-20', pruningEligible: '2-20', ...aCfg } } },
    { name: 'B', priority: 32768, ports: { g1: { nativeVlan: 1, allowedVlans: '1-20', pruningEligible: '2-20', ...bCfg } } },
  ],
  links: [['A', 'g1', 'B', 'g1']],
  trackedVlans: '1,10,15',
});

test('pruning:本侧剪掉 VLAN 15,对侧仍认为可用', () => {
  const result = runScenario({
    ...twoSwitch(),
    timeline: [
      { type: 'prune', switch: 'A', port: 'g1', joined: '2-10' },
      { type: 'frame', id: 'f1', vlan: 15, source: { switch: 'A' } },
      { type: 'frame', id: 'f2', vlan: 15, source: { switch: 'B' } },
      { type: 'frame', id: 'f3', vlan: 10, source: { switch: 'A' } },
    ],
  });
  const f1drops = result.drops.filter((d) => d.frame === 'f1');
  assert.ok(f1drops.some((d) => d.reason === 'pruned' && d.switch === 'A'));
  const f2fwd = result.events.filter((e) => e.type === 'forward' && e.frame === 'f2');
  assert.equal(f2fwd.length, 1, 'B 未修剪,VLAN 15 照常发往 A');
  const f3fwd = result.events.filter((e) => e.type === 'forward' && e.frame === 'f3');
  assert.equal(f3fwd.length, 1, 'joined 的 VLAN 10 正常转发');
  assert.equal(result.errors.length, 0);
});

test('协商延迟:trunk 未就绪丢帧,tick 后恢复', () => {
  const result = runScenario({
    ...twoSwitch({ negotiateDelay: 2 }, { negotiateDelay: 2 }),
    timeline: [
      { type: 'frame', id: 'f1', vlan: 10, source: { switch: 'A' } },
      { type: 'tick', ticks: 2 },
      { type: 'frame', id: 'f2', vlan: 10, source: { switch: 'A' } },
    ],
  });
  assert.ok(result.drops.some((d) => d.frame === 'f1' && d.reason === 'negotiating'));
  assert.ok(result.events.some((e) => e.type === 'forward' && e.frame === 'f2'));
});

test('native VLAN 不一致:无标帧落入错误 VLAN(vlan-leak)', () => {
  const result = runScenario({
    ...twoSwitch({}, { nativeVlan: 10 }),
    timeline: [
      { type: 'frame', id: 'f1', vlan: 1, source: { switch: 'A' } },
    ],
  });
  const leak = result.errors.find((e) => e.kind === 'vlan-leak');
  assert.ok(leak, '应报告 vlan-leak');
  assert.equal(leak.fromVlan, 1);
  assert.equal(leak.toVlan, 10);
  assert.equal(leak.switch, 'B');
});

test('native VLAN 变化:打标行为随之改变', () => {
  const result = runScenario({
    ...twoSwitch(),
    timeline: [
      { type: 'frame', id: 'f1', vlan: 1, source: { switch: 'A' } },
      { type: 'native', switch: 'A', port: 'g1', vlan: 5 },
      { type: 'frame', id: 'f2', vlan: 1, source: { switch: 'A' } },
    ],
  });
  const f1 = result.events.find((e) => e.type === 'forward' && e.frame === 'f1');
  const f2 = result.events.find((e) => e.type === 'forward' && e.frame === 'f2');
  assert.equal(f1.tagged, false, 'native=1 时 VLAN 1 去标');
  assert.equal(f2.tagged, true, 'native 改为 5 后 VLAN 1 带标');
});

const parallel = {
  switches: [
    { name: 'A', priority: 4096, ports: { g1: {}, g2: {} } },
    { name: 'B', priority: 32768, ports: { g1: {}, g2: {} } },
  ],
  links: [['A', 'g1', 'B', 'g1'], ['A', 'g2', 'B', 'g2']],
  trackedVlans: '1',
};

const ROOT_BPDU = (portId) => ({
  rootPriority: 4096, rootId: 'A', cost: 0,
  senderPriority: 4096, senderId: 'A', portId,
});

test('多端口环路:并行链路产生广播环路,BPDU 收敛后消除', () => {
  const loopy = runScenario({
    ...parallel,
    timeline: [{ type: 'frame', id: 'f1', vlan: 1, source: { switch: 'A' } }],
  });
  assert.ok(loopy.errors.some((e) => e.kind === 'loop'), '无 STP 阻塞时应检测到环路');

  const converged = runScenario({
    ...parallel,
    timeline: [
      { type: 'bpdu', switch: 'B', port: 'g1', bpdu: ROOT_BPDU(1) },
      { type: 'bpdu', switch: 'B', port: 'g2', bpdu: ROOT_BPDU(2) },
      { type: 'frame', id: 'f2', vlan: 1, source: { switch: 'A' } },
    ],
  });
  assert.equal(converged.errors.length, 0, 'B/g2 阻塞后无环路');
  assert.ok(
    converged.drops.some((d) => d.reason === 'stp-discarding' && d.switch === 'B' && d.port === 'g2'),
    'B/g2 应处于 discarding',
  );
});

test('端口切换与隔离顺序:逐步阻断冗余路径', () => {
  const result = runScenario({
    switches: [
      { name: 'A', ports: { g1: { allowedVlans: '1-20' }, g2: { allowedVlans: '1-20' } } },
      { name: 'B', ports: { g1: { allowedVlans: '1-20' }, g2: { allowedVlans: '1-20' } } },
      { name: 'C', ports: { g1: { allowedVlans: '1-20' }, g2: { allowedVlans: '1-20' } } },
    ],
    links: [['A', 'g1', 'B', 'g1'], ['A', 'g2', 'C', 'g1'], ['C', 'g2', 'B', 'g2']],
    trackedVlans: '10',
    timeline: [
      { type: 'role', switch: 'C', port: 'g2', instance: 0, role: 'alternate' },
      { type: 'role', switch: 'A', port: 'g1', instance: 0, role: 'alternate' },
    ],
  });
  assert.equal(result.isolations.length > 0, true, '应产生隔离事件');
  const first = result.isolations[0];
  assert.equal(first.order, 2, '第一步仍有直连路径,第二步才隔离');
  assert.equal(first.vlan, 10);
  const pair = `${first.from}->${first.to}`;
  assert.ok(pair === 'A->B' || pair === 'B->A');
});
