import { parseVlanSet } from './vlan.js';

export const PortRole = Object.freeze({
  ROOT: 'root',
  DESIGNATED: 'designated',
  ALTERNATE: 'alternate',
  DISABLED: 'disabled',
});

function cmpId(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 比较 BPDU 向量 (rootPriority, rootId, cost, senderPriority, senderId, portId)。 */
function compareVector(a, b) {
  return (
    a.rootPriority - b.rootPriority ||
    cmpId(a.rootId, b.rootId) ||
    a.cost - b.cost ||
    a.senderPriority - b.senderPriority ||
    cmpId(a.senderId, b.senderId) ||
    a.portId - b.portId
  );
}

/** MSTP 配置:把 VLAN 映射到实例。 */
export class Mstp {
  constructor(instances = [{ id: 0, vlans: '1-4094' }]) {
    this.instances = instances.map((i) => ({ id: i.id, vlans: parseVlanSet(i.vlans) }));
  }

  instanceFor(vlan) {
    for (const inst of this.instances) {
      if (inst.vlans.has(vlan)) return inst.id;
    }
    return this.instances[0].id;
  }
}

/**
 * 简化 (M)STP:每个端口按实例记录收到的最优 BPDU,
 * 据此计算 root / designated / alternate 角色。
 * 也可用 setRole() 直接覆盖角色(模拟管理面或测试端口切换)。
 */
export class Stp {
  constructor({ priority = 32768, id, mstp = new Mstp() }) {
    this.self = { priority, id };
    this.mstp = mstp;
    this.ports = new Map(); // name → Map(instanceId → {received?, roleOverride?})
  }

  addPort(name) {
    if (!this.ports.has(name)) this.ports.set(name, new Map());
  }

  entry(portName, instance) {
    const instMap = this.ports.get(portName);
    if (!instMap.has(instance)) instMap.set(instance, {});
    return instMap.get(instance);
  }

  /** bpdu: {instance?, rootPriority, rootId, cost, senderPriority, senderId, portId?} */
  receiveBpdu(portName, bpdu) {
    const instance = bpdu.instance ?? 0;
    this.entry(portName, instance).received = {
      rootPriority: bpdu.rootPriority,
      rootId: bpdu.rootId,
      cost: bpdu.cost,
      senderPriority: bpdu.senderPriority,
      senderId: bpdu.senderId,
      portId: bpdu.portId ?? 0,
    };
  }

  setRole(portName, instance, role) {
    this.entry(portName, instance).roleOverride = role;
  }

  clearRole(portName, instance) {
    delete this.entry(portName, instance).roleOverride;
  }

  /** 计算某实例下所有端口的角色。 */
  computeRoles(instance) {
    const selfVector = {
      rootPriority: this.self.priority,
      rootId: this.self.id,
      cost: 0,
      senderPriority: this.self.priority,
      senderId: this.self.id,
      portId: 0,
    };
    let best = selfVector;
    let bestPort = null;
    for (const [name, instMap] of this.ports) {
      const rec = instMap.get(instance)?.received;
      if (!rec) continue;
      const v = { ...rec, cost: rec.cost + 1 };
      if (compareVector(v, best) < 0) {
        best = v;
        bestPort = name;
      }
    }

    const roles = new Map();
    for (const [name, instMap] of this.ports) {
      let role;
      if (bestPort === null || name === bestPort) {
        role = bestPort === null ? PortRole.DESIGNATED : PortRole.ROOT;
      } else {
        const rec = instMap.get(instance)?.received;
        if (rec) {
          const sendVector = {
            rootPriority: best.rootPriority,
            rootId: best.rootId,
            cost: best.cost,
            senderPriority: this.self.priority,
            senderId: this.self.id,
            portId: 0,
          };
          role = compareVector(rec, sendVector) < 0 ? PortRole.ALTERNATE : PortRole.DESIGNATED;
        } else {
          role = PortRole.DESIGNATED;
        }
      }
      const override = instMap.get(instance)?.roleOverride;
      roles.set(name, override ?? role);
    }
    return roles;
  }

  roleFor(portName, vlan) {
    const instance = this.mstp.instanceFor(vlan);
    return this.computeRoles(instance).get(portName) ?? PortRole.DISABLED;
  }

  isForwarding(portName, vlan) {
    const role = this.roleFor(portName, vlan);
    return role === PortRole.ROOT || role === PortRole.DESIGNATED;
  }
}
