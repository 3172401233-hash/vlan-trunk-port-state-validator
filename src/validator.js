import { Network, SwitchNode } from './network.js';
import { parseVlanSet } from './vlan.js';

/** 数据平面可达性:按真实帧语义(打标/去标/修剪/STP)做 BFS。 */
export function computeReachability(network, trackedVlans) {
  const reach = new Map();
  for (const swName of network.switches.keys()) {
    for (const vlan of trackedVlans) {
      const visited = new Set([`${swName}|${vlan}`]);
      const queue = [{ sw: swName, vlan }];
      while (queue.length > 0) {
        const { sw, vlan } = queue.shift();
        const node = network.switches.get(sw);
        for (const [portName, port] of node.ports) {
          if (!node.stp.isForwarding(portName, vlan)) continue;
          const eg = port.egress({ vlan });
          if (eg.action !== 'forward') continue;
          const peer = network.links.get(`${sw}/${portName}`);
          if (!peer) continue;
          const [psw, pp] = peer.split('/');
          const ing = network.port(psw, pp).ingress({ vlan, tagged: eg.tagged });
          if (ing.drop) continue;
          const key = `${psw}|${ing.vlan}`;
          if (!visited.has(key)) {
            visited.add(key);
            queue.push({ sw: psw, vlan: ing.vlan });
          }
        }
      }
      reach.set(`${swName}|${vlan}`, visited);
    }
  }
  return reach;
}

function connectedPairs(reach, switches, trackedVlans) {
  const connected = new Set();
  for (const a of switches) {
    for (const vlan of trackedVlans) {
      const seen = reach.get(`${a}|${vlan}`);
      for (const b of switches) {
        if (a !== b && seen.has(`${b}|${vlan}`)) connected.add(`${a}|${b}|${vlan}`);
      }
    }
  }
  return connected;
}

/**
 * 场景验证器:按时间线回放配置事件与帧,输出有序结果。
 * timeline 步骤:tick / bpdu / role / native / prune / frame。
 */
export function runScenario(scenario) {
  const network = new Network();
  for (const spec of scenario.switches) {
    const node = new SwitchNode(spec);
    for (const [portName, cfg] of Object.entries(spec.ports ?? {})) {
      node.addPort(portName, cfg);
    }
    network.addSwitch(node);
  }
  for (const [a, pa, b, pb] of scenario.links ?? []) {
    network.connect(a, pa, b, pb);
  }

  const trackedVlans = [...parseVlanSet(scenario.trackedVlans ?? '1')];
  const switchNames = [...network.switches.keys()];
  let reach = computeReachability(network, trackedVlans);
  let connected = connectedPairs(reach, switchNames, trackedVlans);

  const out = { events: [], errors: [], drops: [], isolations: [] };
  let order = 0;

  const refreshIsolation = () => {
    const nextReach = computeReachability(network, trackedVlans);
    const nextConnected = connectedPairs(nextReach, switchNames, trackedVlans);
    for (const key of connected) {
      if (!nextConnected.has(key)) {
        const [from, to, vlan] = key.split('|');
        out.isolations.push({ order, from, to, vlan: Number(vlan) });
      }
    }
    reach = nextReach;
    connected = nextConnected;
  };

  for (const step of scenario.timeline ?? []) {
    order += 1;
    switch (step.type) {
      case 'tick':
        network.tick(step.ticks ?? 1);
        out.events.push({ order, type: 'tick', ticks: step.ticks ?? 1 });
        refreshIsolation();
        break;
      case 'bpdu':
        network.switches.get(step.switch).stp.receiveBpdu(step.port, step.bpdu);
        out.events.push({ order, type: 'bpdu', switch: step.switch, port: step.port });
        refreshIsolation();
        break;
      case 'role': {
        const stp = network.switches.get(step.switch).stp;
        if (step.role === null) stp.clearRole(step.port, step.instance ?? 0);
        else stp.setRole(step.port, step.instance ?? 0, step.role);
        out.events.push({ order, type: 'role', switch: step.switch, port: step.port, role: step.role });
        refreshIsolation();
        break;
      }
      case 'native':
        network.port(step.switch, step.port).setNativeVlan(step.vlan);
        out.events.push({ order, type: 'native', switch: step.switch, port: step.port, vlan: step.vlan });
        refreshIsolation();
        break;
      case 'prune':
        network.port(step.switch, step.port).applyPeerAdvertisement(parseVlanSet(step.joined));
        out.events.push({ order, type: 'prune', switch: step.switch, port: step.port, joined: step.joined });
        refreshIsolation();
        break;
      case 'frame': {
        const frameEvents = network.sendFrame({ source: step.source, frame: step });
        for (const ev of frameEvents) {
          const stamped = { order, ...ev };
          out.events.push(stamped);
          if (ev.type === 'error') out.errors.push(stamped);
          if (ev.type === 'drop') out.drops.push(stamped);
        }
        break;
      }
      default:
        throw new Error(`unknown timeline step: ${step.type}`);
    }
  }
  return out;
}
