import { expect, it } from "vitest";
import { allowsRedirect, clientReader, clientUrl, isPublic, parseClient } from "../../src/server/auth/clients.ts";

const ID = "https://app.example.com/oauth/client.json";
const doc = (more: object = {}) => JSON.stringify({ client_id: ID, client_name: "App", redirect_uris: ["https://app.example.com/back"], token_endpoint_auth_method: "none", ...more });
const parse = (more?: object) => parseClient(new URL(ID), doc(more));

it("knows addresses that are not on the open internet", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.31.0.1", "169.254.169.254", "100.100.1.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:db8::1", "nonsense", ""])
    expect(isPublic(ip), ip).toBe(false);
  for (const ip of ["8.8.8.8", "172.32.0.1", "160.79.104.10", "2606:4700::1111", "2a00:1450::1"]) expect(isPublic(ip), ip).toBe(true);
});

it("accepts only plain https addresses as client IDs", () => {
  expect(clientUrl(ID).host).toBe("app.example.com");
  for (const id of ["", "app", "http://app.example.com/c", "https://app.example.com", "https://app.example.com/", "https://app.example.com:8443/c", "https://u:p@app.example.com/c", `${ID}?a=1`, `${ID}#a`, "https://127.0.0.1/c", "https://[::1]/c", "https://localhost/c",
    "https://2130706433/c", "https://App.example.com/c", "https://app.example.com/a/../c", ` ${ID}`, `https://app.example.com/${"a".repeat(2000)}`])
    expect(() => clientUrl(id), id).toThrow("did not say who it is");
});

it("reads only what an app may claim for its own site", () => {
  expect(parse()).toEqual({ id: ID, name: "App", host: "app.example.com", redirects: ["https://app.example.com/back"] });
  expect(parse({ redirect_uris: ["https://evil.example/back", "http://app.example.com/back", "app://back", "https://app.example.com:444/x", "https://u@app.example.com/x", "http://localhost/cb", "http://localhost.evil.example/cb"] }).redirects).toEqual(["http://localhost/cb"]);
  expect(parse({ client_name: "Cl\u202eaude\n\n<b>" + "x".repeat(200) }).name).toMatch(/^Cl aude <b>x+$/);
  expect(parse({ client_name: "Cl\u202eaude\n\n<b>" + "x".repeat(200) }).name).toHaveLength(45);
  expect(parse({ client_name: "\u200b" }).name).toBe("app.example.com");
  for (const bad of [{ client_id: `${ID}x` }, { client_name: 3 }, { redirect_uris: [] }, { redirect_uris: "x" }]) expect(() => parse(bad), JSON.stringify(bad)).toThrow("not valid");
  expect(() => parseClient(new URL(ID), "<html>")).toThrow("could not be read");
  // Methods: the newer list wins, as ChatGPT's document needs.
  expect(() => parse({ token_endpoint_auth_method: "private_key_jwt" })).toThrow("does not support");
  expect(parse({ token_endpoint_auth_method: "private_key_jwt", token_endpoint_auth_methods_supported: ["none", "private_key_jwt"] }).name).toBe("App");
});

it("matches return addresses exactly, apart from the port on this device", () => {
  const web = parse();
  for (const to of ["https://app.example.com/back/", "https://app.example.com/back?x=1", "https://APP.example.com/back", "https://app.example.com:444/back", "http://localhost:1/back"]) expect(allowsRedirect(web, to), to).toBe(false);
  expect(allowsRedirect(web, "https://app.example.com/back")).toBe(true);
  const local = parse({ redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"] });
  for (const to of ["http://localhost:3118/callback", "http://127.0.0.1:9/callback", "http://localhost/callback"]) expect(allowsRedirect(local, to), to).toBe(true);
  for (const to of ["https://localhost:3118/callback", "http://localhost:3118/other", "http://localhost:3118/callback?x", "http://[::1]:1/callback", "http://a@localhost:1/callback", "http://localhost.evil.example:1/callback", "http://localhost:1/callback#x"]) expect(allowsRedirect(local, to), to).toBe(false);
});

it("never connects to this computer or its network, and asks once in a while", async () => {
  const reports: unknown[] = [];
  const real = clientReader((_, e) => { reports.push(e); });
  await expect(real("https://localtest.localhost/c")).rejects.toThrow("could not check");
  expect(String(reports[0])).toMatch(/public address|ENOTFOUND/);
  let calls = 0;
  const read = clientReader(() => {}, async () => { calls++; return doc(); });
  expect((await read(ID)).name).toBe("App");
  await read(ID);
  expect(calls).toBe(1);
});
