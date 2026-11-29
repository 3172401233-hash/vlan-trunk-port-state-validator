# vlan-trunk-port-state-validator

验证 trunk pruning、native VLAN 和帧路径。

> **注意:本项目中所有帧均为内存中的模拟对象,不发送、接收或构造任何真实网络流量。**
> 所有 BPDU、数据帧、链路都只是 JavaScript 数据结构,用于离线验证 trunk 状态机行为。

运行环境:Node.js 24.16.0(要求 >= 24.16.0)。

## 模块

- `src/vlan.js` — VLAN 集合解析/格式化(`"1,10-20"` 形式)。
- `src/trunk.js` — Trunk 端口状态机:
  - 协商延迟:`negotiateDelay > 0` 时端口处于 `negotiating`,收发均丢弃,`tick()` 推进后进入 `trunk`;
  - 修剪:`pruned = (allowed ∩ eligible) − 对端 joined`,native VLAN 永不修剪;未收到对端通告时不修剪;
  - 打标:egress 时 native VLAN 去标、其余带标;ingress 无标帧归入本端口 native VLAN。
- `src/stp.js` — 简化 (M)STP:按实例记录端口收到的最优 BPDU,计算
  root / designated / alternate 角色;MSTP 多实例独立计算;`setRole()` 可覆盖角色模拟端口切换。
- `src/network.js` — 交换机/链路拓扑与帧泛洪模拟,检测环路(`loop`)、
  VLAN 泄漏(`vlan-leak`,native VLAN 不一致导致无标帧落入错误 VLAN)。
- `src/validator.js` — 场景验证器:按时间线回放 `tick / bpdu / role / native / prune / frame`
  事件,输出有序的错误转发(`errors`)、丢帧(`drops`)和隔离事件(`isolations`,含发生顺序)。

## 用法

```js
import { runScenario } from './src/validator.js';

const result = runScenario({
  switches: [
    { name: 'A', priority: 4096,  ports: { g1: { nativeVlan: 1, allowedVlans: '1-20', pruningEligible: '2-20' } } },
    { name: 'B', priority: 32768, ports: { g1: { nativeVlan: 1, allowedVlans: '1-20', pruningEligible: '2-20' } } },
  ],
  links: [['A', 'g1', 'B', 'g1']],
  trackedVlans: '1,10,15',
  timeline: [
    { type: 'prune', switch: 'A', port: 'g1', joined: '2-10' },   // A 剪掉 11-20
    { type: 'frame', id: 'f1', vlan: 15, source: { switch: 'A' } }, // → drop: pruned
    { type: 'frame', id: 'f2', vlan: 15, source: { switch: 'B' } }, // → B 仍认为可用,照常转发
  ],
});
console.log(result.drops, result.errors, result.isolations);
```

## 测试

```sh
node --test
```

覆盖:pruning(含对侧仍认为被剪 VLAN 可用的不对称场景)、trunk 协商延迟、
native VLAN 不一致与运行中变化、MSTP 多实例、多端口环路及 BPDU 收敛、
端口角色切换与隔离顺序。
