import { parseVlanSet, intersect, difference } from './vlan.js';

export const TrunkState = Object.freeze({
  NEGOTIATING: 'negotiating',
  TRUNK: 'trunk',
});

/**
 * Trunk 端口状态机。
 *
 * - 协商延迟:negotiateDelay > 0 时端口先处于 negotiating,
 *   需 tick() 推进 negotiateDelay 个时钟后才进入 trunk,期间收发均丢弃。
 * - 修剪:peer 通过 applyPeerAdvertisement() 告知它"需要"的 VLAN
 *   (joined 集合)。本端口 pruned = (allowed ∩ eligible) − joined。
 *   native VLAN 永不修剪。未收到任何通告时不修剪(向所有 VLAN 泛洪)。
 * - 打标:egress 时 native VLAN 去标,其余带标;ingress 无标帧归入 native。
 */
export class TrunkPort {
  constructor({
    name,
    nativeVlan = 1,
    allowedVlans = '1-4094',
    pruningEligible = [],
    negotiateDelay = 0,
  }) {
    this.name = name;
    this.nativeVlan = nativeVlan;
    this.allowedVlans = parseVlanSet(allowedVlans);
    this.pruningEligible = parseVlanSet(pruningEligible);
    this.remainingDelay = negotiateDelay;
    this.peerJoined = null; // null = 尚未收到对端修剪通告
  }

  get state() {
    return this.remainingDelay > 0 ? TrunkState.NEGOTIATING : TrunkState.TRUNK;
  }

  tick(n = 1) {
    const before = this.state;
    this.remainingDelay = Math.max(0, this.remainingDelay - n);
    return before !== this.state; // true 表示本次 tick 刚进入 trunk
  }

  setNativeVlan(vlan) {
    parseVlanSet([vlan]);
    this.nativeVlan = vlan;
  }

  /** 本端口向对端通告自己希望接收的 VLAN(allowed ∩ eligible)。 */
  advertisement() {
    return intersect(this.allowedVlans, this.pruningEligible);
  }

  applyPeerAdvertisement(joinedVlans) {
    this.peerJoined = parseVlanSet(joinedVlans);
  }

  prunedVlans() {
    if (this.peerJoined === null) return new Set();
    const candidates = intersect(this.allowedVlans, this.pruningEligible);
    const pruned = difference(candidates, this.peerJoined);
    pruned.delete(this.nativeVlan); // native 不可修剪
    return pruned;
  }

  /** 当前可转发的 VLAN 集合;协商中返回 null。 */
  effectiveVlans() {
    if (this.state !== TrunkState.TRUNK) return null;
    const eff = difference(this.allowedVlans, this.prunedVlans());
    eff.add(this.nativeVlan);
    return eff;
  }

  /** 出方向:{vlan} → {action:'forward', tagged} 或 {action:'drop', reason} */
  egress(frame) {
    if (this.state !== TrunkState.TRUNK) {
      return { action: 'drop', reason: 'negotiating' };
    }
    const { vlan } = frame;
    if (!this.allowedVlans.has(vlan)) {
      return { action: 'drop', reason: 'not-allowed' };
    }
    if (this.prunedVlans().has(vlan)) {
      return { action: 'drop', reason: 'pruned' };
    }
    return { action: 'forward', tagged: vlan !== this.nativeVlan };
  }

  /** 入方向:{vlan, tagged} → {vlan} 或 {drop:true, reason} */
  ingress(frame) {
    if (this.state !== TrunkState.TRUNK) {
      return { drop: true, reason: 'negotiating' };
    }
    const vlan = frame.tagged ? frame.vlan : this.nativeVlan;
    if (!this.allowedVlans.has(vlan)) {
      return { drop: true, reason: 'not-allowed' };
    }
    return { drop: false, vlan };
  }
}
