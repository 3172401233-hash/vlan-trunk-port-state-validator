import { TrunkPort, TrunkState } from './trunk.js';
import { Stp, Mstp } from './stp.js';

export class SwitchNode {
  constructor({ name, priority = 32768, id = name, instances }) {
    this.name = name;
    this.stp = new Stp({ priority, id, mstp: new Mstp(instances) });
    this.ports = new Map();
  }

  addPort(name, trunkConfig = {}) {
    const port = new TrunkPort({ name, ...trunkConfig });
    this.ports.set(name, port);
    this.stp.addPort(name);
    return port;
  }
}

const portKey = (sw, port) => `${sw}/${port}`;
const splitKey = (key) => key.split('/');

export class Network {
  constructor() {
    this.switches = new Map();
    this.links = new Map();
  }

  addSwitch(node) {
    this.switches.set(node.name, node);
    return node;
  }

  port(swName, portName) {
    return this.switches.get(swName).ports.get(portName);
  }

  connect(swA, portA, swB, portB) {
    this.links.set(portKey(swA, portA), portKey(swB, portB));
    this.links.set(portKey(swB, portB), portKey(swA, portA));
    this.exchangeAdvertisements(swA, portA, swB, portB);
  }

  exchangeAdvertisements(swA, portA, swB, portB) {
    const a = this.port(swA, portA);
    const b = this.port(swB, portB);
    if (a.state === TrunkState.TRUNK && b.state === TrunkState.TRUNK) {
      a.applyPeerAdvertisement(b.advertisement());
      b.applyPeerAdvertisement(a.advertisement());
    }
  }

  tick(n = 1) {
    for (let i = 0; i < n; i += 1) {
      const justUp = [];
      for (const [swName, sw] of this.switches) {
        for (const [portName, port] of sw.ports) {
          if (port.tick(1)) justUp.push([swName, portName]);
        }
      }
      for (const [swName, portName] of justUp) {
        const peer = this.links.get(portKey(swName, portName));
        if (peer) {
          const [psw, pp] = splitKey(peer);
          this.exchangeAdvertisements(swName, portName, psw, pp);
        }
      }
    }
  }

  sendFrame({ source, frame }) {
    const events = [];
    const visited = new Set();
    const queue = [{ sw: source.switch, inPort: source.port ?? null, wire: { ...frame } }];
    let hops = 0;

    while (queue.length > 0) {
      const { sw: swName, inPort, wire } = queue.shift();
      hops += 1;
      if (hops > 256) {
        events.push({ type: 'error', kind: 'ttl-exceeded', frame: frame.id });
        break;
      }
      const node = this.switches.get(swName);
      const local = { id: wire.id, vlan: wire.vlan, kind: wire.kind ?? 'broadcast' };

      if (inPort !== null) {
        const port = node.ports.get(inPort);
        const ing = port.ingress(wire);
        if (ing.drop) {
          events.push({
            type: 'drop', frame: wire.id, switch: swName, port: inPort,
            vlan: wire.vlan, reason: ing.reason,
          });
          continue;
        }
        if (ing.vlan !== wire.vlan) {
          events.push({
            type: 'error', kind: 'vlan-leak', frame: wire.id, switch: swName,
            port: inPort, fromVlan: wire.vlan, toVlan: ing.vlan,
          });
        }
        local.vlan = ing.vlan;
        if (!node.stp.isForwarding(inPort, local.vlan)) {
          events.push({
            type: 'drop', frame: local.id, switch: swName, port: inPort,
            vlan: local.vlan, reason: 'stp-discarding',
          });
          continue;
        }
      }

      const visitKey = `${swName}|${local.vlan}`;
      if (visited.has(visitKey)) {
        events.push({
          type: 'error', kind: 'loop', frame: local.id,
          switch: swName, vlan: local.vlan,
        });
        continue;
      }
      visited.add(visitKey);

      for (const [portName, port] of node.ports) {
        if (portName === inPort) continue;
        if (!node.stp.isForwarding(portName, local.vlan)) {
          events.push({
            type: 'drop', frame: local.id, switch: swName, port: portName,
            vlan: local.vlan, reason: 'stp-discarding',
          });
          continue;
        }
        const eg = port.egress(local);
        if (eg.action === 'drop') {
          events.push({
            type: 'drop', frame: local.id, switch: swName, port: portName,
            vlan: local.vlan, reason: eg.reason,
          });
          continue;
        }
        const peer = this.links.get(portKey(swName, portName));
        const outWire = { id: local.id, vlan: local.vlan, tagged: eg.tagged, kind: local.kind };
        if (!peer) {
          events.push({
            type: 'deliver', frame: local.id, switch: swName, port: portName,
            vlan: local.vlan, tagged: eg.tagged,
          });
          continue;
        }
        const [psw, pp] = splitKey(peer);
        events.push({
          type: 'forward', frame: local.id, from: portKey(swName, portName),
          to: peer, vlan: local.vlan, tagged: eg.tagged,
        });
        queue.push({ sw: psw, inPort: pp, wire: outWire });
      }
    }
    return events;
  }
}
