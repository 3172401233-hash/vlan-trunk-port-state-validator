import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Stp, Mstp, PortRole } from '../src/stp.js';

const ROOT_BPDU = {
  rootPriority: 4096, rootId: 'aa', cost: 0,
  senderPriority: 4096, senderId: 'aa', portId: 1,
};

test('无 BPDU 时自认为是根,全部 designated', () => {
  const stp = new Stp({ priority: 32768, id: 'bb' });
  stp.addPort('p1');
  stp.addPort('p2');
  assert.equal(stp.roleFor('p1', 10), PortRole.DESIGNATED);
  assert.ok(stp.isForwarding('p2', 10));
});

test('收到更优 BPDU:最优端口变 root,其余按比较定 designated/alternate', () => {
  const stp = new Stp({ priority: 32768, id: 'bb' });
  stp.addPort('p1');
  stp.addPort('p2');
  stp.receiveBpdu('p1', ROOT_BPDU);
  assert.equal(stp.roleFor('p1', 10), PortRole.ROOT);
  assert.equal(stp.roleFor('p2', 10), PortRole.DESIGNATED);
  // p2 收到比自己会发出的更优的 BPDU(对端网桥更优)→ alternate
  stp.receiveBpdu('p2', {
    rootPriority: 4096, rootId: 'aa', cost: 1,
    senderPriority: 8192, senderId: 'cc', portId: 1,
  });
  assert.equal(stp.roleFor('p2', 10), PortRole.ALTERNATE);
  assert.ok(!stp.isForwarding('p2', 10));
});

test('MSTP:不同实例独立计算角色', () => {
  const mstp = new Mstp([
    { id: 0, vlans: '1-9' },
    { id: 1, vlans: '10-20' },
  ]);
  const stp = new Stp({ priority: 32768, id: 'bb', mstp });
  stp.addPort('p1');
  stp.receiveBpdu('p1', { ...ROOT_BPDU, instance: 1 });
  assert.equal(stp.roleFor('p1', 15), PortRole.ROOT, '实例 1 中 p1 为 root');
  assert.equal(stp.roleFor('p1', 5), PortRole.DESIGNATED, '实例 0 不受影响');
  assert.ok(!stp.isForwarding('p1', 15) === false);
});

test('端口切换:setRole 覆盖与清除改变转发状态', () => {
  const stp = new Stp({ priority: 32768, id: 'bb' });
  stp.addPort('p1');
  assert.ok(stp.isForwarding('p1', 10));
  stp.setRole('p1', 0, PortRole.ALTERNATE);
  assert.ok(!stp.isForwarding('p1', 10), '切到 alternate 后丢弃');
  stp.setRole('p1', 0, PortRole.DISABLED);
  assert.ok(!stp.isForwarding('p1', 10));
  stp.clearRole('p1', 0);
  assert.ok(stp.isForwarding('p1', 10), '清除覆盖后恢复 designated');
});
