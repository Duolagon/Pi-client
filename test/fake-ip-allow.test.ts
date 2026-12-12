import assert from "node:assert/strict";
import { test } from "node:test";
import { blockedAddress } from "../src/permission-extension.ts";

test("198.18.0.0/15 is blocked as a literal IP", () => {
	assert.equal(blockedAddress("198.18.2.11"), true);
	assert.equal(blockedAddress("198.19.255.1"), true);
	assert.equal(blockedAddress("::ffff:198.18.2.11"), true);
});

test("198.18.0.0/15 is allowed when it is a proxy fake-ip DNS answer", () => {
	assert.equal(blockedAddress("198.18.2.11", true), false);
	assert.equal(blockedAddress("198.19.0.5", true), false);
	assert.equal(blockedAddress("::ffff:198.18.2.11", true), false);
});

test("other private ranges stay blocked for DNS answers", () => {
	for (const ip of ["127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.169.254", "172.16.0.1", "100.64.0.1", "::1", "fd00::1"])
		assert.equal(blockedAddress(ip, true), true, ip);
	assert.equal(blockedAddress("8.8.8.8", true), false);
});

test("IPv6 forms that embed or tunnel private IPv4 are blocked", () => {
	// IPv4-compatible literals, also covering :: and ::1.
	for (const ip of ["::", "::1", "::a00:1", "::10.0.0.1", "::ffff:10.0.0.1", "::ffff:0a00:0001", "0:0:0:0:0:ffff:10.0.0.1"])
		assert.equal(blockedAddress(ip), true, ip);
	// NAT64 64:ff9b::/96 and 6to4 2002::/16 embed an IPv4 address.
	assert.equal(blockedAddress("64:ff9b::a00:1"), true);
	assert.equal(blockedAddress("64:ff9b::10.0.0.1"), true);
	assert.equal(blockedAddress("64:ff9b::808:808"), false);
	assert.equal(blockedAddress("2002:0a00:0001::"), true);
	assert.equal(blockedAddress("2002:0808:0808::"), false);
	// fc00::/7 unique-local, fe80::/9 covering link-local and site-local, ff00::/8 multicast.
	for (const ip of ["fc00::1", "fd00::1", "fe80::1", "fea0::1", "fec0::1", "feff::1", "ff02::1"])
		assert.equal(blockedAddress(ip), true, ip);
	// Public ranges stay reachable, including fake-ip-off answers.
	assert.equal(blockedAddress("2606:4700:4700::1111"), false);
	assert.equal(blockedAddress("64:ff9b::808:808", true), false);
	assert.equal(blockedAddress("::ffff:198.18.0.1", true), false);
});
