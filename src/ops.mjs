// Configuration operations shared by the agent tool (`toolbox_configure`) and the human panel.
// `actor` is "agent" or "human". The rules that make agent-driven setup safe live here, in one place:
//   * mode "off": agents cannot change anything;
//   * anything that changes WHAT gets executed (command/args/cwd/url/env keys) is only PROPOSED by an agent (mode "propose")
//     and takes effect when a human approves it; mode "free" lets agents apply it directly (not recommended);
//   * harmless fields (description, autostart, idleMinutes, profiles) apply immediately;
//   * only a human can change the agent mode or turn administrator access on.
import { analyzeDefinition, assertName, fingerprint, loadConfig, normalizeDefinition, saveConfig, CLIENTS, AGENT_MODES, UserError } from "./config.mjs";
import { approve, createProposal, deleteProposal, dropApproval, getProposal, isApproved, listProposals } from "./approvals.mjs";
import { logEvent } from "./usage.mjs";

const MAX_PENDING_PROPOSALS = 20; // an agent cannot flood the approval screen

function load() {
  const { config, error } = loadConfig();
  if (error) throw new UserError(error);
  return config;
}

function guardAgent(config, actor) {
  if (actor === "agent" && config.agentConfig.mode === "off") {
    throw new UserError("configuration by agents is switched off (agentConfig.mode = off). Ask the human to change it in the panel.");
  }
}

/** Add a server or change an existing one. Returns { status: "applied" | "proposed", message, proposalId?, warnings }. */
export function setServer({ name, definition, actor, client }) {
  assertName(name);
  const config = load();
  guardAgent(config, actor);
  const existing = config.servers[name];
  const merged = normalizeDefinition({ ...(existing ?? {}), ...definition });
  const changesExecution = !existing || fingerprint(existing) !== fingerprint(merged);
  const warnings = analyzeDefinition(merged, existing);
  // A server whose current definition has no approval (for example edited by hand outside the toolbox) never becomes approved
  // as a side effect of a small edit: the agent has to PROPOSE it (a human reads the whole command) and the panel only saves.
  const existingApproved = !existing || isApproved(name, existing);

  if (!changesExecution && existingApproved) {
    config.servers[name] = merged; // only autostart / idleMinutes changed (they are not part of what a human approves)
    saveConfig(config);
    logEvent({ type: "config", client, detail: `updated ${name}` });
    return { status: "applied", message: `${name} updated.`, warnings };
  }
  if (actor === "human" && !existingApproved) {
    config.servers[name] = merged;
    saveConfig(config);
    logEvent({ type: "config", client, detail: `edited ${name} (still not approved)` });
    return { status: "applied", message: `${name} saved, but it is still NOT approved: its definition was changed outside the toolbox. Ask an agent to propose it again, or remove it.`, warnings };
  }
  if (actor === "agent" && config.agentConfig.mode === "propose") {
    if (listProposals().length >= MAX_PENDING_PROPOSALS) throw new UserError(`there are already ${MAX_PENDING_PROPOSALS} proposals waiting for a human: wait for them to be decided`);
    const proposalId = createProposal({ client, action: existing ? "update" : "add", name, definition: merged });
    logEvent({ type: "config", client, detail: `proposed ${existing ? "change to" : "new server"} ${name}` });
    return {
      status: "proposed",
      proposalId,
      warnings,
      message: `Proposal recorded for "${name}". It does NOT take effect until a human approves it in the toolbox panel (tray icon > Open panel, or call toolbox_configure with action "open_panel"). Do not try to work around this.`,
    };
  }
  config.servers[name] = merged;
  saveConfig(config);
  approve(name, merged, actor === "human" ? "human" : "free-mode");
  logEvent({ type: "config", client, detail: `${existing ? "changed" : "added"} ${name} (${actor})` });
  return { status: "applied", message: `${name} ${existing ? "changed" : "added"}.`, warnings };
}

export function removeServer({ name, actor, client }) {
  const config = load();
  guardAgent(config, actor);
  if (!config.servers[name]) throw new UserError(`unknown server: ${name}`);
  delete config.servers[name];
  for (const p of Object.values(config.profiles)) p.alwaysVisible = (p.alwaysVisible ?? []).filter((n) => n !== name);
  saveConfig(config);
  dropApproval(name);
  logEvent({ type: "config", client, detail: `removed ${name}` });
  return { status: "applied", message: `${name} removed.` };
}

/** profileClient: which agent client the list is for ("claude" | "codex"); client: who is asking (for the usage log). */
export function setProfile({ profileClient, alwaysVisible, actor, client }) {
  if (!CLIENTS.includes(profileClient)) throw new UserError(`client must be one of: ${CLIENTS.join(", ")}`);
  if (!Array.isArray(alwaysVisible) || !alwaysVisible.every((n) => typeof n === "string")) throw new UserError("alwaysVisible must be an array of server names");
  const config = load();
  guardAgent(config, actor);
  const unknown = alwaysVisible.filter((n) => !config.servers[n]);
  if (unknown.length) throw new UserError(`unknown servers: ${unknown.join(", ")}`);
  config.profiles[profileClient] = { alwaysVisible: [...new Set(alwaysVisible)] };
  saveConfig(config);
  logEvent({ type: "config", client, detail: `profile ${profileClient}: ${alwaysVisible.join(", ") || "(none)"}` });
  return { status: "applied", message: `Profile ${profileClient} updated.` };
}

export function setLanguage({ language, actor, client }) {
  if (language !== null && !["en", "pt-BR"].includes(language)) throw new UserError('language must be "en", "pt-BR" or null');
  const config = load();
  guardAgent(config, actor);
  config.language = language;
  saveConfig(config);
  logEvent({ type: "config", client, detail: `language ${language ?? "auto"}` });
  return { status: "applied", message: "Language updated." };
}

// ---------- human-only operations ----------
export function approveProposal(id) {
  const p = getProposal(id);
  if (!p) throw new UserError("proposal not found (already decided or expired)");
  const config = load();
  const def = normalizeDefinition(p.definition);
  assertName(p.name);
  config.servers[p.name] = def;
  saveConfig(config);
  approve(p.name, def, "human");
  deleteProposal(id);
  logEvent({ type: "config", client: "human", detail: `approved ${p.action} ${p.name}` });
  return { status: "applied", message: `${p.name} approved.` };
}

export function rejectProposal(id) {
  const p = getProposal(id);
  if (!p) throw new UserError("proposal not found (already decided or expired)");
  deleteProposal(id);
  logEvent({ type: "config", client: "human", detail: `rejected ${p.action} ${p.name}` });
  return { status: "applied", message: `${p.name} rejected.` };
}

export function setAgentMode(mode) {
  if (!AGENT_MODES.includes(mode)) throw new UserError(`mode must be one of: ${AGENT_MODES.join(", ")}`);
  const config = load();
  config.agentConfig.mode = mode;
  saveConfig(config);
  logEvent({ type: "config", client: "human", detail: `agent configuration mode: ${mode}` });
  return { status: "applied", message: `Agent configuration mode: ${mode}.` };
}

/** Turning this on only lets agents ASK. The helper must also be installed, and every command needs a human click. */
export function setAdminEnabled(enabled) {
  const config = load();
  config.admin.enabled = enabled === true;
  saveConfig(config);
  logEvent({ type: "config", client: "human", detail: `administrator access ${config.admin.enabled ? "enabled" : "disabled"}` });
  return { status: "applied", message: `Administrator access ${config.admin.enabled ? "enabled" : "disabled"}.` };
}

export { isApproved };
