'use strict';
// A realistic but entirely fake UniFi Network site, in the MongoDB (BSON) shape.
// Addresses are RFC 5737 (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24), MACs
// are locally administered (02:...), names end in example.invalid, and every
// secret is a placeholder of the form fixture-*.
const { oid, Long } = require('./bson');

const T0 = new Date('2026-03-01T09:00:00Z');
const epoch = d => Math.floor(d.getTime() / 1000);
const mac = n => '02:00:5e:' + [n >> 16, (n >> 8) & 255, n & 255].map(x => x.toString(16).padStart(2, '0')).join(':');

function buildDataset() {
  const siteDefault = oid(1), siteSuper = oid(1);
  const S = siteDefault.hex;
  const id = {};
  const mk = (name, tag) => (id[name] = oid(tag));

  // ── firewall zones (Network 9+) ──
  const zones = ['internal', 'external', 'gateway', 'vpn', 'hotspot', 'dmz'].map(z => ({
    _id: mk('zone_' + z, 2), site_id: S, name: z.charAt(0).toUpperCase() + z.slice(1), zone_key: z,
    default_action: z === 'internal' ? 'allow' : 'block', attr_no_delete: true, network_ids: [],
  }));

  // ── networks ──
  const networkconf = [
    { _id: mk('net_default', 3), site_id: S, name: 'Default', purpose: 'corporate', ip_subnet: '192.0.2.1/24', vlan_enabled: false,
      dhcpd_enabled: true, dhcpd_start: '192.0.2.6', dhcpd_stop: '192.0.2.254', dhcpd_leasetime: 86400, dhcpd_dns_enabled: false,
      domain_name: 'lan.example.invalid', igmp_snooping: true, mdns_enabled: true, networkgroup: 'LAN', enabled: true, is_nat: true,
      firewall_zone_id: id.zone_internal.hex, setting_preference: 'manual', ipv6_interface_type: 'none' },
    { _id: mk('net_staff', 3), site_id: S, name: 'Staff', purpose: 'corporate', vlan: 10, vlan_enabled: true, ip_subnet: '198.51.100.1/25',
      dhcpd_enabled: true, dhcpd_start: '198.51.100.10', dhcpd_stop: '198.51.100.120', dhcpd_leasetime: 43200,
      dhcpd_dns_enabled: true, dhcpd_dns_1: '198.51.100.53', dhcpd_dns_2: '192.0.2.53', dhcpd_ntp_enabled: true, dhcpd_ntp_1: '192.0.2.123',
      dhcpd_boot_enabled: true, dhcpd_boot_filename: 'pxelinux.0', dhcpd_tftp_server: '192.0.2.69',
      networkgroup: 'LAN', enabled: true, is_nat: true, firewall_zone_id: id.zone_internal.hex,
      ipv6_interface_type: 'pd', ipv6_ra_enabled: true, ipv6_pd_start: '::2', ipv6_pd_stop: '::7d1' },
    { _id: mk('net_iot', 3), site_id: S, name: 'IoT', purpose: 'corporate', vlan: 20, vlan_enabled: true, ip_subnet: '203.0.113.1/26',
      dhcpd_enabled: true, dhcpd_start: '203.0.113.10', dhcpd_stop: '203.0.113.60', dhcpd_dns_enabled: false,
      network_isolation_enabled: true, networkgroup: 'LAN', enabled: true, is_nat: true, firewall_zone_id: id.zone_dmz.hex },
    { _id: mk('net_guest', 3), site_id: S, name: 'Guest', purpose: 'guest', vlan: 30, vlan_enabled: true, ip_subnet: '203.0.113.129/26',
      dhcpd_enabled: true, dhcpd_start: '203.0.113.140', dhcpd_stop: '203.0.113.190', dhcpd_dns_enabled: true, dhcpd_dns_1: '192.0.2.53',
      networkgroup: 'LAN', enabled: true, is_nat: true, firewall_zone_id: id.zone_hotspot.hex },
    { _id: mk('net_wan', 3), site_id: S, name: 'Primary WAN', purpose: 'wan', wan_networkgroup: 'WAN', wan_type: 'pppoe',
      wan_username: 'fixture-user@isp.example.invalid', x_wan_password: 'fixture-pass-wan', wan_vlan_enabled: true, wan_vlan: 2,
      wan_dns1: '192.0.2.53', wan_load_balance_type: 'failover-only', wan_smartq_enabled: true, wan_smartq_up_rate: 20000,
      wan_smartq_down_rate: 100000, firewall_zone_id: id.zone_external.hex, enabled: true },
    { _id: mk('net_vpn', 3), site_id: S, name: 'Branch IPsec', purpose: 'site-vpn', vpn_type: 'ipsec-vpn',
      x_ipsec_pre_shared_key: 'fixture-psk-ipsec', ipsec_peer_ip: '198.51.100.200', ipsec_local_ip: '192.0.2.1',
      ipsec_remote_subnets: ['10.99.0.0/24'], ipsec_key_exchange: 'ikev2', ipsec_encryption: 'aes256', ipsec_hash: 'sha256',
      ipsec_ike_dh_group: 14, ipsec_esp_dh_group: 14, ipsec_pfs: true, enabled: true, firewall_zone_id: id.zone_vpn.hex },
  ];

  // ── user groups / ap groups ──
  const usergroup = [
    { _id: mk('ug_default', 4), site_id: S, name: 'Default', qos_rate_max_up: -1, qos_rate_max_down: -1, attr_no_delete: true },
    { _id: mk('ug_guest', 4), site_id: S, name: 'Guest 10M', qos_rate_max_up: 2000, qos_rate_max_down: 10000 },
  ];
  const apgroup = [
    { _id: mk('apg_all', 4), site_id: S, name: 'All APs', attr_no_delete: true, device_macs: [mac(0x300), mac(0x301)] },
    { _id: mk('apg_lobby', 4), site_id: S, name: 'Lobby', device_macs: [mac(0x300)] },
  ];
  const wlangroup = [{ _id: mk('wg_default', 4), site_id: S, name: 'Default', attr_no_delete: true }];

  // ── RADIUS ──
  const radiusprofile = [
    { _id: mk('radius_ent', 5), site_id: S, name: 'Enterprise RADIUS', vlan_enabled: true, use_usg_auth_server: false,
      auth_servers: [{ ip: '192.0.2.10', port: 1812, x_secret: 'fixture-radius-secret-1' }],
      acct_servers: [{ ip: '192.0.2.10', port: 1813, x_secret: 'fixture-radius-secret-2' }],
      interim_update_enabled: true, interim_update_interval: 3600 },
  ];
  const account = [
    { _id: mk('acct_1', 5), site_id: S, name: 'fixture-radius-user', x_password: 'fixture-pass-radius', vlan: 10, tunnel_type: 13, tunnel_medium_type: 6 },
    { _id: mk('acct_2', 5), site_id: S, name: 'fixture-vpn-user', x_password: 'fixture-pass-l2tp' },
  ];

  // ── Wi-Fi ──
  const wlanconf = [
    { _id: mk('wlan_staff', 6), site_id: S, name: 'Fixture-Staff', enabled: true, security: 'wpapsk', wpa_mode: 'wpa2', wpa_enc: 'ccmp',
      x_passphrase: 'fixture-pass-1', networkconf_id: id.net_staff.hex, usergroup_id: id.ug_default.hex, wlan_bands: ['2g', '5g'],
      ap_group_ids: [id.apg_all.hex], fast_roaming_enabled: true, bss_transition: true, pmf_mode: 'optional', minrate_ng_enabled: true,
      minrate_ng_data_rate_kbps: 12000, group_rekey: 3600, dtim_mode: 'default', x_iapp_key: 'fixture-iapp-key-0001', hide_ssid: false },
    { _id: mk('wlan_wpa3', 6), site_id: S, name: 'Fixture-WPA3', enabled: true, security: 'wpapsk', wpa_mode: 'wpa3', wpa_enc: 'gcmp',
      wpa3_support: true, wpa3_transition: false, pmf_mode: 'required', sae_pwe: 'h2e', x_passphrase: 'fixture-pass-2',
      networkconf_id: id.net_default.hex, wlan_bands: ['5g', '6g'], mlo_enabled: true, hide_ssid: true, ap_group_ids: [id.apg_all.hex] },
    { _id: mk('wlan_ppsk', 6), site_id: S, name: 'Fixture-PPSK', enabled: true, security: 'wpapsk', wpa_mode: 'wpa2', x_passphrase: 'fixture-pass-3',
      networkconf_id: id.net_iot.hex, private_preshared_keys_enabled: true,
      private_preshared_keys: [{ password: 'fixture-ppsk-iot', networkconf_id: id.net_iot.hex }, { password: 'fixture-ppsk-staff', networkconf_id: id.net_staff.hex }],
      wlan_bands: ['2g'], ap_group_ids: [id.apg_all.hex] },
    { _id: mk('wlan_guest', 6), site_id: S, name: 'Fixture-Guest', enabled: true, security: 'open', is_guest: true, networkconf_id: id.net_guest.hex,
      usergroup_id: id.ug_guest.hex, l2_isolation: true, schedule_enabled: true, schedule: ['mon|0800-1800', 'tue|0800-1800'], ap_group_ids: [id.apg_lobby.hex] },
    { _id: mk('wlan_ent', 6), site_id: S, name: 'Fixture-Enterprise', enabled: false, security: 'wpaeap', wpa_mode: 'wpa2',
      radiusprofile_id: id.radius_ent.hex, networkconf_id: id.net_staff.hex, ap_group_ids: [id.apg_all.hex] },
  ];

  // ── port profiles ──
  const portconf = [
    { _id: mk('pc_disabled', 7), site_id: S, name: 'Disabled', forward: 'disabled', attr_no_delete: true },
    { _id: mk('pc_iot_trunk', 7), site_id: S, name: 'IoT Trunk', forward: 'customize', native_networkconf_id: id.net_iot.hex,
      tagged_vlan_mgmt: 'custom', excluded_networkconf_ids: [id.net_guest.hex], poe_mode: 'auto', stp_port_mode: true,
      stormctrl_bcast_enabled: true, stormctrl_bcast_rate: 100, lldpmed_enabled: true, isolation: false, op_mode: 'switch' },
    { _id: mk('pc_access_staff', 7), site_id: S, name: 'Staff access', forward: 'native', native_networkconf_id: id.net_staff.hex,
      poe_mode: 'off', dot1x_ctrl: 'force_authorized', egress_rate_limit_kbps_enabled: true, egress_rate_limit_kbps: 500000 },
  ];

  // ── devices ──
  const udmMac = mac(0x100), swMac = mac(0x200), apMac = mac(0x300), ap2Mac = mac(0x301);
  const switchPorts = Array.from({ length: 24 }, (_, i) => ({
    port_idx: i + 1, name: `Port ${i + 1}`, enable: i !== 23, up: i < 12, speed: i < 12 ? 1000 : 0, full_duplex: i < 12,
    poe_caps: 7, poe_mode: i < 8 ? 'auto' : 'off', poe_class: i < 4 ? 'Class 4' : undefined, poe_power: i < 4 ? '6.42' : undefined,
    portconf_id: i < 8 ? id.pc_iot_trunk.hex : undefined, media: 'GE', is_uplink: i === 0, rx_bytes: new Long(123456789 * (i + 1)), tx_bytes: new Long(98765432 * (i + 1)),
  })).map(p => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)));
  switchPorts.push({ port_idx: 25, name: 'SFP+ 1', up: true, speed: 10000, media: 'SFP+', enable: true, is_uplink: false });
  switchPorts.push({ port_idx: 26, name: 'SFP+ 2', up: false, media: 'SFP+', enable: true });
  const device = [
    { _id: mk('dev_udm', 8), site_id: S, type: 'udm', model: 'UDMPRO', name: 'Fixture Gateway', mac: udmMac, ip: '192.0.2.1',
      serial: 'FIXTURE0001', version: '4.1.13.12345', adopted: true, cfgversion: 'abc123', uptime: 864000 + 3723, board_rev: 7,
      x_authkey: 'fixture-authkey-udm', x_fingerprint: 'aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99', inform_url: 'http://192.0.2.1:8080/inform',
      license_state: 'registered', provisioned_at: epoch(T0), last_seen: epoch(T0), system_stats: { cpu: '7.5', mem: '41.2' }, general_temperature: 52,
      ethernet_table: [{ port_idx: 1, name: 'eth0', mac: mac(0x101), num_port: 8 }, { port_idx: 9, name: 'eth8', mac: mac(0x109) }, { port_idx: 10, name: 'eth9', mac: mac(0x10a) }],
      port_overrides: [{ port_idx: 9, name: 'WAN 1', native_networkconf_id: id.net_wan.hex }, { port_idx: 2, name: 'NAS uplink', portconf_id: id.pc_access_staff.hex }],
      port_table: [{ port_idx: 9, name: 'WAN 1', up: true, speed: 1000, enable: true }, { port_idx: 10, name: 'WAN 2 (SFP+)', up: false, enable: true }] },
    { _id: mk('dev_sw', 8), site_id: S, type: 'usw', model: 'US24P250', name: 'Fixture Switch 24 PoE', mac: swMac, ip: '192.0.2.2',
      serial: 'FIXTURE0002', version: '7.1.26.15869', adopted: true, uptime: 3600 * 50, total_max_power: 250, has_fan: true, has_temperature: true,
      general_temperature: 44, x_authkey: 'fixture-authkey-sw', snmp_community: 'fixture-community',
      port_table: switchPorts,
      port_overrides: [
        { port_idx: 1, name: 'Uplink to gateway' },
        { port_idx: 3, name: 'Camera', poe_mode: 'pasv24', portconf_id: id.pc_iot_trunk.hex },
        { port_idx: 5, name: 'Printer', native_networkconf_id: id.net_staff.hex, forward: 'native' },
        { port_idx: 24, name: 'Unused', forward: 'disabled', portconf_id: id.pc_disabled.hex },
      ],
      lldp_table: [{ chassis_id: udmMac, port_id: 'eth1', system_name: 'fixture-gw.example.invalid', local_port_idx: 1, capabilities: ['router', 'bridge'], system_description: 'Fixture gateway' }] },
    { _id: mk('dev_ap', 8), site_id: S, type: 'uap', model: 'U6PRO', name: 'Fixture AP Lobby', mac: apMac, ip: '192.0.2.3', serial: 'FIXTURE0003',
      version: '6.6.77.15354', adopted: true, x_authkey: 'fixture-authkey-ap', num_sta: 4, uptime: 7200,
      radio_table: [
        { name: 'wifi0', radio: 'ng', channel: 6, ht: 20, tx_power_mode: 'medium', min_rssi_enabled: true, min_rssi: -80, antenna_gain: 4, nss: 2 },
        { name: 'wifi1', radio: 'na', channel: 36, ht: 80, tx_power_mode: 'high', has_dfs: true, nss: 4 },
      ],
      radio_table_stats: [{ name: 'wifi0', cu_total: 34, cu_self_rx: 10, cu_self_tx: 5, num_sta: 3 }, { name: 'wifi1', cu_total: 12, num_sta: 1 }],
      vap_table: [
        { essid: 'Fixture-Staff', bssid: mac(0x3f0), radio: 'na', channel: 36, num_sta: 1, security: 'wpapsk', usage: 'user', wlanconf_id: id.wlan_staff.hex, up: true },
        { essid: 'Fixture-Guest', bssid: mac(0x3f1), radio: 'ng', channel: 6, num_sta: 3, is_guest: true, usage: 'guest', wlanconf_id: id.wlan_guest.hex, up: true },
      ],
      port_table: [{ port_idx: 1, name: 'Main', up: true, speed: 2500, enable: true }],
      lldp_table: [{ chassis_id: swMac, port_id: 'Port 4', system_name: 'fixture-sw', local_port_idx: 1 }] },
    { _id: mk('dev_ap2', 8), site_id: S, type: 'uap', model: 'U7PG2', name: '', mac: ap2Mac, adopted: false, version: '4.3.28.11361', model_in_eol: true },
  ];

  // ── clients ──
  const user = [
    { _id: mk('u_nas', 9), site_id: S, mac: mac(0x500), name: 'nas01', hostname: 'nas01', oui: 'FixtureCo', use_fixedip: true, fixed_ip: '198.51.100.20',
      network_id: id.net_staff.hex, local_dns_record_enabled: true, local_dns_record: 'nas01.lan.example.invalid', is_wired: true,
      first_seen: epoch(T0) - 86400 * 90, last_seen: epoch(T0), note: 'Primary file server' },
    { _id: mk('u_printer', 9), site_id: S, mac: mac(0x501), name: 'printer-2f', hostname: 'PRN-2F', use_fixedip: true, fixed_ip: '198.51.100.30',
      network_id: id.net_staff.hex, is_wired: true, last_seen: epoch(T0) },
    { _id: mk('u_cam', 9), site_id: S, mac: mac(0x502), hostname: 'cam-front', use_fixedip: true, fixed_ip: '203.0.113.20', network_id: id.net_iot.hex,
      virtual_network_override_id: id.net_iot.hex, local_dns_record_enabled: true, local_dns_record: 'cam-front.iot.example.invalid', is_wired: false },
    { _id: mk('u_laptop', 9), site_id: S, mac: mac(0x503), hostname: 'laptop-fixture', oui: 'Fixture Laptops', is_wired: false, last_ip: '198.51.100.44',
      usergroup_id: id.ug_default.hex, tx_bytes: new Long(5_000_000_000), rx_bytes: new Long(12_000_000_000) },
    { _id: mk('u_guest', 9), site_id: S, mac: mac(0x504), hostname: 'guest-phone', is_guest: true, is_wired: false },
    { _id: mk('u_blocked', 9), site_id: S, mac: mac(0x505), name: 'blocked-device', blocked: true, is_wired: false },
    { _id: mk('u_nameless', 9), site_id: S, mac: mac(0x506) },
  ];

  // ── admins ──
  const admin = [
    { _id: mk('admin_owner', 10), name: 'fixture-owner', email: 'owner@example.invalid', is_super: true, email_alert_enabled: true,
      x_shadow: '$6$fixturesalt$' + 'x'.repeat(86), time_created: epoch(T0) - 86400 * 400, last_site_id: S, two_factor_auth_enabled: true, locale: 'en_AU' },
    { _id: mk('admin_ro', 10), name: 'fixture-readonly', email: 'readonly@example.invalid', is_super: false, sso_account: 'fixture-sso@example.invalid',
      two_factor_auth_enabled: false },
    { _id: mk('admin_legacy', 10), name: 'fixture-legacy', x_shadow: '$6$fixturesalt2$' + 'y'.repeat(86) },
  ];

  // ── firewall ──
  const firewallgroup = [
    { _id: mk('fg_rfc1918', 11), site_id: S, name: 'Fixture Private Ranges', group_type: 'address-group', group_members: ['192.0.2.0/24', '198.51.100.0/24', '203.0.113.0/24'] },
    { _id: mk('fg_web', 11), site_id: S, name: 'Web ports', group_type: 'port-group', group_members: ['80', '443', '8443'] },
    { _id: mk('fg_v6', 11), site_id: S, name: 'Doc v6', group_type: 'ipv6-address-group', group_members: ['2001:db8::/32'] },
  ];
  const firewallrule = [
    { _id: mk('fr_1', 12), site_id: S, name: 'Block IoT to Staff', ruleset: 'LAN_IN', rule_index: 2000, action: 'drop', protocol: 'all', enabled: true,
      src_networkconf_id: id.net_iot.hex, src_networkconf_type: 'NETv4', dst_networkconf_id: id.net_staff.hex, dst_networkconf_type: 'NETv4', logging: true },
    { _id: mk('fr_2', 12), site_id: S, name: 'Allow established', ruleset: 'LAN_IN', rule_index: 1999, action: 'accept', protocol: 'all', enabled: true,
      state_established: true, state_related: true },
    { _id: mk('fr_3', 12), site_id: S, name: 'Allow web to DMZ', ruleset: 'WAN_IN', rule_index: 3000, action: 'accept', protocol: 'tcp', enabled: false,
      dst_firewallgroup_ids: [id.fg_web.hex], src_firewallgroup_ids: [id.fg_rfc1918.hex] },
  ];
  const firewall_policy = [
    { _id: mk('fp_1', 13), site_id: S, name: 'IoT to Internal: block', action: 'BLOCK', index: 10000, enabled: true, logging: true, protocol: 'all',
      source: { zone_id: id.zone_dmz.hex, matching_target: 'NETWORK', network_ids: [id.net_iot.hex] },
      destination: { zone_id: id.zone_internal.hex, matching_target: 'ANY' } },
    { _id: mk('fp_2', 13), site_id: S, name: 'Allow HTTPS to NAS', action: 'ALLOW', index: 10001, enabled: true, protocol: 'tcp',
      source: { zone_id: id.zone_external.hex, matching_target: 'IP', ips: ['198.51.100.200'] },
      destination: { zone_id: id.zone_internal.hex, matching_target: 'IP', ips: ['198.51.100.20'], port_matching_type: 'OBJECT', port_group_id: id.fg_web.hex } },
    { _id: mk('fp_3', 13), site_id: S, name: 'Guest isolation', action: 'REJECT', index: 10002, enabled: false,
      source: { zone_id: id.zone_hotspot.hex }, destination: { zone_id: id.zone_internal.hex, matching_target: 'IP', ip_group_id: id.fg_rfc1918.hex } },
  ];
  const predefined_firewall_rule = [
    { _id: mk('pfr_1', 13), site_id: S, name: 'Allow Return Traffic', direction: 'internal->external', action: 'ALLOW', enabled: true },
    { _id: mk('pfr_2', 13), site_id: S, key: 'block_invalid', action: 'BLOCK' },
  ];
  const portforward = [
    { _id: mk('pf_https', 14), site_id: S, name: 'NAS HTTPS', enabled: true, proto: 'tcp', src: 'any', dst_port: '8443', fwd: '198.51.100.20', fwd_port: '443', pfwd_interface: 'wan', log: true },
    { _id: mk('pf_game', 14), site_id: S, name: 'Game server', enabled: false, proto: 'tcp_udp', src: '203.0.113.200', dst_port: '27015', fwd: '198.51.100.60', pfwd_interface: 'wan2' },
  ];
  const routing = [
    { _id: mk('rt_1', 14), site_id: S, name: 'Branch office', type: 'static-route', enabled: true, 'static-route_network': '10.99.0.0/24',
      'static-route_nexthop': '192.0.2.250', 'static-route_distance': 1, 'static-route_type': 'nexthop-route' },
    { _id: mk('rt_2', 14), site_id: S, name: 'Null route lab', type: 'static-route', enabled: false, 'static-route_network': '10.98.0.0/16',
      'static-route_type': 'blackhole', 'static-route_distance': 250 },
    { _id: mk('rt_3', 14), site_id: S, name: 'Via IoT', type: 'static-route', enabled: true, 'static-route_network': '10.97.0.0/24',
      'static-route_type': 'interface-route', 'static-route_interface': id.net_iot.hex, 'static-route_distance': 5 },
  ];
  const nat_rule = [{ _id: mk('nat_1', 14), site_id: S, name: 'Masquerade branch', type: 'MASQUERADE', source_ip: '10.99.0.0/24', enabled: true }];
  const traffic_rule = [{ _id: mk('tr_1', 14), site_id: S, description: 'Block social at work', action: 'BLOCK', enabled: true,
    domains: [{ domain: 'social.example.invalid' }].map(d => d.domain), network_ids: [id.net_staff.hex], schedule: { mode: 'EVERY_WEEK' } }];
  const traffic_route = [{ _id: mk('trt_1', 14), site_id: S, description: 'Route streaming via WAN2', next_hop_type: 'wan', enabled: true,
    regions: ['AU'], target_devices: [{ client_mac: mac(0x503) }], kill_switch_enabled: true }];
  const qos_rule = [{ _id: mk('qos_1', 14), site_id: S, name: 'Limit guests', objective: 'LIMIT', enabled: true, upload_limit_kbps: 2000, download_limit_kbps: 10000, index: 1 }];
  // Collection names that the README lists but index.html does not read (see report).
  const firewallzone = [{ _id: mk('fz_legacyname', 14), site_id: S, name: 'Legacy-named zone (firewallzone)' }];
  const firewallzonepolicy = [{ _id: mk('fzp_legacyname', 14), site_id: S, name: 'Legacy-named policy (firewallzonepolicy)', action: 'BLOCK' }];

  // ── services ──
  const scheduletask = [
    { _id: mk('st_1', 15), site_id: S, name: 'Weekly AP firmware upgrade', action: 'upgrade', cron: '0 3 * * 0', enabled: true, upgrade_targets: [{ mac: apMac }] },
    { _id: mk('st_2', 15), site_id: S, name: 'Speed test', action: 'speedtest', cron: '30 2 * * *', enabled: false },
  ];
  const schedule_task = [{ _id: mk('st_legacy', 15), site_id: S, name: 'Name used in README (schedule_task)', action: 'reboot', cron: '0 4 1 * *' }];
  const dynamicdns = [{ _id: mk('ddns_1', 15), site_id: S, service: 'dyndns', host_name: 'fixture.example.invalid', login: 'fixture-ddns-user',
    x_password: 'fixture-pass-ddns', interface: 'wan', server: 'members.example.invalid' }];
  const dhcpoption = [{ _id: mk('dhcpopt_1', 15), site_id: S, name: 'fixture-tftp', code: 66, type: 'text', width: 8, signed: false }];
  const dhcp_option = [{ _id: mk('dhcpopt_legacy', 15), site_id: S, name: 'Name used in task brief (dhcp_option)', code: 150, type: 'ipaddress' }];
  const wireguard_user = [
    { _id: mk('wg_1', 15), site_id: S, name: 'fixture-laptop-vpn', public_key: 'FIXTUREpublicKEYaaaaaaaaaaaaaaaaaaaaaaaaaaa=', x_private_key: 'FIXTUREprivateKEYbbbbbbbbbbbbbbbbbbbbbbbbbb=',
      preshared_key: 'FIXTUREpskcccccccccccccccccccccccccccccccccc=', allowed_ips: ['192.168.255.2/32'], network_id: id.net_vpn.hex, enabled: true },
  ];
  const doh_servers = [{ _id: mk('doh_1', 15), site_id: S, name: 'Fixture DoH', url: 'https://doh.example.invalid/dns-query', enabled: true }];
  const static_dns = [
    { _id: mk('sdns_1', 15), site_id: S, key: 'intranet.example.invalid', value: '198.51.100.21', record_type: 'A', enabled: true },
    { _id: mk('sdns_2', 15), site_id: S, key: 'mail.example.invalid', value: 'mx.example.invalid', record_type: 'cname', enabled: false },
  ];
  const hotspotop = [{ _id: mk('hso_1', 16), site_id: S, name: 'frontdesk', x_password: 'fixture-pass-hotspot', note: 'Reception' }];
  const hotspotpackage = [{ _id: mk('hsp_1', 16), site_id: S, name: 'Day pass', duration_minutes: 1440, qos_rate_max_up: 2000, qos_rate_max_down: 10000,
    quota_kbytes: 1048576, cost: 5, currency: 'AUD', enabled: true }];
  const voucher = Array.from({ length: 5 }, (_, i) => ({ _id: mk('v_' + i, 16), site_id: S, code: String(1000000000 + i * 1111111), duration: 480,
    quota: 1, used: i < 2 ? 1 : 0, note: i === 0 ? 'conference' : '', create_time: epoch(T0) }));
  const content_filtering = [{ _id: mk('cf_1', 16), site_id: S, name: 'Kids filter', enabled: true, network_ids: [id.net_guest.hex], categories: ['ADULT'] }];

  // ── settings ──
  const setting = [
    { _id: mk('s_mgmt', 17), site_id: S, key: 'mgmt', x_ssh_enabled: true, x_ssh_username: 'fixture-ssh', x_ssh_password: 'fixture-pass-ssh',
      x_ssh_keys: [{ name: 'fixture-key', type: 'ssh-ed25519', key: 'AAAAC3FixtureKeyOnly' }], led_enabled: true, advanced_feature_enabled: true },
    { _id: mk('s_conn', 17), site_id: S, key: 'connectivity', enabled: true, uplink_type: 'gateway', x_mesh_essid: 'vwire-fixture', x_mesh_psk: 'fixture-pass-mesh' },
    { _id: mk('s_super_mgmt', 17), site_id: siteSuper.hex, key: 'super_mgmt', autobackup_enabled: true, autobackup_days: 30, x_ssh_password: 'fixture-pass-super-ssh',
      discoverable: false, google_maps_api_key: 'fixture-maps-key' },
    { _id: mk('s_guest', 17), site_id: S, key: 'guest_access', auth: 'hotspot', portal_enabled: true, x_password: 'fixture-pass-guestportal', redirect_url: 'https://welcome.example.invalid/',
      allowed_subnet_1: '203.0.113.0/24', voucher_enabled: true, payment_enabled: false },
    { _id: mk('s_country', 17), site_id: S, key: 'country', code: 36 },
    { _id: mk('s_ntp', 17), site_id: S, key: 'ntp', ntp_server_1: '0.pool.example.invalid', setting_preference: 'manual' },
    { _id: mk('s_radius', 17), site_id: S, key: 'radius', enabled: true, x_secret: 'fixture-radius-builtin-secret', auth_port: 1812 },
    { _id: mk('s_locale', 17), site_id: S, key: 'locale', timezone: 'Australia/Brisbane' },
  ];

  const site = [
    { _id: siteDefault, name: 'default', desc: 'Fixture HQ', role: 'admin', attr_hidden_id: 'default', attr_no_delete: true, country: 'AU', timezone: 'Australia/Brisbane' },
    { _id: siteSuper, name: 'super', desc: 'Super', attr_hidden: true, attr_hidden_id: 'super', attr_no_delete: true },
  ];

  return {
    site, setting, networkconf, wlanconf, user, device, portconf, admin, usergroup, apgroup, wlangroup,
    firewallgroup, firewallrule, firewall_zone: zones, firewall_policy, predefined_firewall_rule, portforward, routing,
    nat_rule, traffic_rule, traffic_route, qos_rule, firewallzone, firewallzonepolicy,
    radiusprofile, account, scheduletask, schedule_task, dynamicdns, dhcpoption, dhcp_option, wireguard_user, doh_servers, static_dns,
    hotspotop, hotspotpackage, voucher, content_filtering,
    // empty collection: mongodump writes metadata for it even with no docs
    event: [],
  };
}

module.exports = { buildDataset, mac, T0 };
