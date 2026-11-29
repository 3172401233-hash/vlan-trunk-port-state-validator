import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TrunkPort, TrunkState } from '../src/trunk.js';
import { parseVlanSet, formatVlanSet } from '../src/vlan.js';

test('vlan set 解析与格式化', () => {
  const s = parseVlanSet('1,10-12,20');
  assert.deepEqual([...s].sort((a, b) => a - b), [1, 10, 11, 12, 20]);
  assert.equal(formatVlanSet(s), '1,10-12,20');
  assert.throws(() => parseVlanSet('0'), RangeError);
  assert.throws(() => parseVlanSet('4095'), RangeError);
});

test('协商延迟:进入 trunk 前收发均丢弃', () => {
  const p = new TrunkPort({ name: 'g0/1', negotiateDelay: 3, allowedVlans: '1-10' });
  assert.equal(p.state, TrunkState.NEGOTIATING);
  assert.equal(p.egress({ vlan: 5 }).reason, 'negotiating');
  assert.equal(p.ingress({ vlan: 5, tagged: true }).reason, 'negotiating');
  assert.equal(p.effectiveVlans(), null);
  p.tick(2);
  assert.equal(p.state, TrunkState.NEGOTIATING);
  p.tick(1);
  assert.equal(p.state, TrunkState.TRUNK);
  assert.equal(p.egress({ vlan: 5 }).action, 'forward');
});

test('pruning:按对端通告修剪,native 不可修剪', () => {
  const p = new TrunkPort({
    name: 'g0/1', nativeVlan: 1, allowedVlans: '1-20', pruningEligible: '2-20',
  });
  // 未收到通告:不修剪
  assert.equal(p.prunedVlans().size, 0);
  p.applyPeerAdvertisement('10-12');
  const pruned = p.prunedVlans();
  assert.ok(!pruned.has(1), 'native VLAN 不修剪');
  assert.ok(!pruned.has(10) && !pruned.has(12), '对端 joined 的不修剪');
  assert.ok(pruned.has(15), '对端未 joined 的 eligible VLAN 被修剪');
  assert.equal(p.egress({ vlan: 15 }).reason, 'pruned');
  assert.equal(p.egress({ vlan: 10 }).action, 'forward');
  assert.equal(p.egress({ vlan: 30 }).reason, 'not-allowed');
  // 对侧仍认为 VLAN 15 可用(allowed 未变),只是本侧 egress 剪掉
  assert.ok(p.allowedVlans.has(15));
  assert.ok(!p.effectiveVlans().has(15));
});

test('native VLAN:egress 去标,ingress 无标帧归入 native', () => {
  const p = new TrunkPort({ name: 'g0/1', nativeVlan: 10, allowedVlans: '1-20' });
  assert.deepEqual(p.egress({ vlan: 10 }), { action: 'forward', tagged: false });
  assert.deepEqual(p.egress({ vlan: 11 }), { action: 'forward', tagged: true });
  assert.deepEqual(p.ingress({ vlan: 0, tagged: false }), { drop: false, vlan: 10 });
  assert.deepEqual(p.ingress({ vlan: 12, tagged: true }), { drop: false, vlan: 12 });
  assert.equal(p.ingress({ vlan: 30, tagged: true }).reason, 'not-allowed');
});

test('native VLAN 变化:旧 native 帧改带标,新 native 去标', () => {
  const p = new TrunkPort({ name: 'g0/1', nativeVlan: 1, allowedVlans: '1-20' });
  assert.equal(p.egress({ vlan: 1 }).tagged, false);
  p.setNativeVlan(20);
  assert.equal(p.egress({ vlan: 1 }).tagged, true, '旧 native 现在带标');
  assert.equal(p.egress({ vlan: 20 }).tagged, false, '新 native 去标');
  assert.deepEqual(p.ingress({ vlan: 0, tagged: false }), { drop: false, vlan: 20 });
});
