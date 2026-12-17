import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  hashPassword,
  passwordHashPattern,
  verifyPassword,
} from "./panel-auth.js";

export function validateEnvironmentPassword(env: NodeJS.ProcessEnv) {
  if (env.PANEL_PASSWORD_HASH) {
    if (!passwordHashPattern.test(env.PANEL_PASSWORD_HASH))
      throw new Error(
        "Set a valid PANEL_PASSWORD_HASH using pnpm panel:password.",
      );
  } else if (env.PANEL_PASSWORD && !validPassword(env.PANEL_PASSWORD)) {
    throw new Error(
      "PANEL_PASSWORD must be between 8 and 256 characters long.",
    );
  }
}

export function validPassword(password: string) {
  return password.length >= 8 && password.length <= 256;
}

export const usernamePattern = /^[A-Za-z0-9][A-Za-z0-9._@-]{2,63}$/;
export function validUsername(username: string) {
  return usernamePattern.test(username);
}

export async function environmentPasswordHash(env: NodeJS.ProcessEnv) {
  validateEnvironmentPassword(env);
  return (
    env.PANEL_PASSWORD_HASH ||
    (env.PANEL_PASSWORD ? await hashPassword(env.PANEL_PASSWORD) : "")
  );
}

export type PanelRole = "admin" | "member";

/** The account a panel session acts for. The epoch changes when its sessions must end. */
export interface PanelIdentity {
  id: string;
  username: string;
  role: PanelRole;
  epoch: number;
}

export interface PanelUserSummary {
  id: string;
  username: string;
  role: PanelRole;
  createdAt: number;
  disabledAt: number | null;
}

export type PanelInvitationStatus = "pending" | "used" | "revoked" | "expired";

export interface PanelInvitationSummary {
  id: string;
  role: PanelRole;
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  status: PanelInvitationStatus;
  usedBy: string | null;
}

/** The first administrator created from a password configured before user accounts existed. */
export const BOOTSTRAP_USERNAME = "admin";
/** Synthetic administrator for panels created without an authentication service (tests and tools). */
export const STATIC_ADMIN: PanelIdentity = Object.freeze({
  id: "00000000-0000-4000-8000-000000000000",
  username: BOOTSTRAP_USERNAME,
  role: "admin",
  epoch: 0,
});

export const INVITATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_USERS = 200;
const MAX_INVITATIONS = 100;
const INVITATION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

interface StoredUser {
  id: string;
  username: string;
  passwordHash: string;
  role: PanelRole;
  createdAt: number;
  disabledAt: number | null;
  epoch: number;
}

interface StoredInvitation {
  id: string;
  tokenDigest: string;
  role: PanelRole;
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
  usedBy: string | null;
  revokedAt: number | null;
}

interface StoredState {
  version: 1;
  users: StoredUser[];
  invitations: StoredInvitation[];
}

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const time = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const role = (value: unknown): value is PanelRole =>
  value === "admin" || value === "member";

function parseState(text: string): StoredState {
  const invalid = () =>
    new Error(
      "The saved panel users file is invalid. Restore it before starting Nimbot.",
    );
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw invalid();
  }
  const state = value as Partial<StoredState> | null;
  if (
    !state ||
    typeof state !== "object" ||
    state.version !== 1 ||
    !Array.isArray(state.users) ||
    !Array.isArray(state.invitations) ||
    state.users.length > MAX_USERS ||
    state.invitations.length > MAX_INVITATIONS
  )
    throw invalid();
  const names = new Set<string>();
  const ids = new Set<string>();
  for (const user of state.users as Partial<StoredUser>[]) {
    if (
      !user ||
      typeof user.id !== "string" ||
      !UUID.test(user.id) ||
      ids.has(user.id) ||
      typeof user.username !== "string" ||
      !validUsername(user.username) ||
      names.has(user.username.toLowerCase()) ||
      typeof user.passwordHash !== "string" ||
      !passwordHashPattern.test(user.passwordHash) ||
      !role(user.role) ||
      !time(user.createdAt) ||
      !(user.disabledAt === null || time(user.disabledAt)) ||
      !time(user.epoch)
    )
      throw invalid();
    ids.add(user.id);
    names.add(user.username.toLowerCase());
  }
  for (const invitation of state.invitations as Partial<StoredInvitation>[])
    if (
      !invitation ||
      typeof invitation.id !== "string" ||
      !UUID.test(invitation.id) ||
      typeof invitation.tokenDigest !== "string" ||
      !/^[a-f0-9]{64}$/.test(invitation.tokenDigest) ||
      !role(invitation.role) ||
      typeof invitation.createdBy !== "string" ||
      !time(invitation.createdAt) ||
      !time(invitation.expiresAt) ||
      !(invitation.usedAt === null || time(invitation.usedAt)) ||
      !(invitation.usedBy === null || typeof invitation.usedBy === "string") ||
      !(invitation.revokedAt === null || time(invitation.revokedAt))
    )
      throw invalid();
  return state as StoredState;
}

const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const identity = (user: StoredUser): PanelIdentity => ({
  id: user.id,
  username: user.username,
  role: user.role,
  epoch: user.epoch,
});
const activeAdmins = (state: StoredState) =>
  state.users.filter(
    (user) => user.role === "admin" && user.disabledAt === null,
  );

function invitationStatus(
  invitation: StoredInvitation,
  now: number,
): PanelInvitationStatus {
  if (invitation.usedAt !== null) return "used";
  if (invitation.revokedAt !== null) return "revoked";
  return invitation.expiresAt <= now ? "expired" : "pending";
}

export type AcceptInvitationResult =
  PanelIdentity | "invalid_invitation" | "username_taken" | "user_limit";

export type UpdateUserResult = "saved" | "not_found" | "last_admin";

/**
 * Panel accounts and invitations, kept in one private file beside the legacy password so
 * sign-in works in the recovery panel while the Server database is closed or replaced.
 */
export type PanelAuthentication = ReturnType<typeof createPanelAuthentication>;

/** One instance is shared by the live panel and backup recovery panel. */
export function createPanelAuthentication(
  stateDir: string,
  environmentHash = "",
) {
  const directory = join(stateDir, "panel-auth");
  const usersPath = join(directory, "users.json");
  const legacyPasswordPath = join(directory, "password-hash");
  const tokenPath = join(directory, "setup-token");
  let ready = false;
  let state: StoredState | undefined;
  let token = "";
  let attempts = 0;
  let windowEnd = 0;
  let queue = Promise.resolve();
  let dummyHash: Promise<string> | undefined;
  function serialized<T>(action: () => Promise<T>): Promise<T> {
    const result = queue.then(action);
    queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  async function privateFile(path: string) {
    const info = await lstat(path);
    if (!info.isFile() || info.mode & 0o077)
      throw new Error(
        "Panel authentication files must be private regular files.",
      );
    return readFile(path, "utf8");
  }
  async function optionalPrivateFile(path: string) {
    try {
      return await privateFile(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }
  /** Publishes a complete file. Creation never replaces an existing users file. */
  async function save(next: StoredState, create = false) {
    const temporary = join(
      directory,
      `users-${randomBytes(8).toString("hex")}.tmp`,
    );
    try {
      await writeFile(temporary, JSON.stringify(next), {
        mode: 0o600,
        flag: "wx",
      });
      if (create) await link(temporary, usersPath);
      else await rename(temporary, usersPath);
    } finally {
      await rm(temporary, { force: true });
    }
    state = next;
  }
  function current() {
    if (!ready || !state)
      throw new Error("Panel authentication is unavailable.");
    return state;
  }
  /** Drops finished invitations after the retention period, then the oldest finished ones. */
  function prune(invitations: StoredInvitation[], now: number) {
    const kept = invitations.filter(
      (invitation) =>
        invitationStatus(invitation, now) === "pending" ||
        Math.max(
          invitation.usedAt ?? 0,
          invitation.revokedAt ?? 0,
          invitation.expiresAt,
        ) +
          INVITATION_RETENTION_MS >
          now,
    );
    while (kept.length >= MAX_INVITATIONS) {
      const index = kept.findIndex(
        (invitation) => invitationStatus(invitation, now) !== "pending",
      );
      kept.splice(index === -1 ? 0 : index, 1);
    }
    return kept;
  }
  function findInvitation(submitted: string, now: number) {
    if (!/^[a-f0-9]{64}$/.test(submitted)) return undefined;
    const expected = Buffer.from(digest(submitted), "hex");
    return current().invitations.find(
      (invitation) =>
        timingSafeEqual(Buffer.from(invitation.tokenDigest, "hex"), expected) &&
        invitationStatus(invitation, now) === "pending",
    );
  }
  function nameTaken(username: string) {
    const lower = username.toLowerCase();
    return current().users.some(
      (user) => user.username.toLowerCase() === lower,
    );
  }
  function newUser(
    username: string,
    passwordHash: string,
    userRole: PanelRole,
    now: number,
  ): StoredUser {
    return {
      id: randomUUID(),
      username,
      passwordHash,
      role: userRole,
      createdAt: now,
      disabledAt: null,
      epoch: 0,
    };
  }
  return {
    get ready() {
      return ready;
    },
    get pending() {
      return ready && !state;
    },
    reload() {
      return serialized(async () => {
        ready = false;
        state = undefined;
        token = "";
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const info = await lstat(directory);
        if (!info.isDirectory() || info.mode & 0o077)
          throw new Error("Panel authentication directory must be private.");
        const saved = await optionalPrivateFile(usersPath);
        if (saved !== undefined) state = parseState(saved);
        else {
          // A password configured before accounts existed seeds the first administrator.
          let seed = environmentHash;
          if (!seed)
            seed = (await optionalPrivateFile(legacyPasswordPath)) ?? "";
          if (seed && !passwordHashPattern.test(seed))
            throw new Error(
              "The saved panel password hash is invalid. Restore it before starting Nimbot.",
            );
          if (seed)
            await save(
              {
                version: 1,
                users: [newUser(BOOTSTRAP_USERNAME, seed, "admin", Date.now())],
                invitations: [],
              },
              true,
            );
        }
        if (state) await rm(tokenPath, { force: true });
        else {
          const nextToken = randomBytes(32).toString("hex");
          const temporary = join(
            directory,
            `setup-token-${randomBytes(8).toString("hex")}.tmp`,
          );
          try {
            await writeFile(temporary, nextToken, { mode: 0o600, flag: "wx" });
            await rename(temporary, tokenPath);
          } finally {
            await rm(temporary, { force: true });
          }
          token = nextToken;
        }
        ready = true;
      });
    },
    /** Returns the active account for valid credentials. Unknown names cost the same work. */
    async verify(
      username: string,
      password: string,
    ): Promise<PanelIdentity | undefined> {
      const snapshot = ready ? state : undefined;
      const lower = username.toLowerCase();
      const user = snapshot?.users.find(
        (candidate) => candidate.username.toLowerCase() === lower,
      );
      if (!user || user.disabledAt !== null) {
        dummyHash ??= hashPassword(randomBytes(16).toString("hex"));
        await verifyPassword(password, await dummyHash);
        return undefined;
      }
      const matches = await verifyPassword(password, user.passwordHash);
      // A concurrent change or reload invalidates the result.
      const latest = ready
        ? state?.users.find((u) => u.id === user.id)
        : undefined;
      if (
        !matches ||
        !latest ||
        latest.disabledAt !== null ||
        latest.passwordHash !== user.passwordHash
      )
        return undefined;
      return identity(latest);
    },
    /** The current active account, used to validate each session request. */
    identity(id: string): PanelIdentity | undefined {
      const user = ready ? state?.users.find((u) => u.id === id) : undefined;
      return user && user.disabledAt === null ? identity(user) : undefined;
    },
    /** The oldest active administrator, which adopts agents created before accounts existed. */
    oldestAdmin(): string | undefined {
      if (!ready || !state) return undefined;
      return [...activeAdmins(state)].sort(
        (a, b) => a.createdAt - b.createdAt,
      )[0]?.id;
    },
    setupRetryAfter(now: number) {
      if (now >= windowEnd) {
        attempts = 0;
        windowEnd = now + 15 * 60_000;
      }
      if (attempts >= 5) return Math.ceil((windowEnd - now) / 1000);
      attempts++;
      return 0;
    },
    setup(submittedToken: string, username: string, password: string) {
      return serialized(async () => {
        if (!ready) throw new Error("Panel authentication is unavailable.");
        if (state) return "complete" as const;
        if (
          !/^[a-f0-9]{64}$/.test(submittedToken) ||
          !token ||
          !timingSafeEqual(Buffer.from(submittedToken), Buffer.from(token))
        )
          return "invalid_token" as const;
        if (!validPassword(password) || !validUsername(username))
          throw new Error("Invalid administrator account.");
        const admin = newUser(
          username,
          await hashPassword(password),
          "admin",
          Date.now(),
        );
        await save({ version: 1, users: [admin], invitations: [] }, true);
        token = "";
        attempts = 0;
        // Once published, a leftover token cannot authorize another setup.
        await rm(tokenPath, { force: true }).catch(() => {});
        return identity(admin);
      });
    },
    users(): PanelUserSummary[] {
      return current().users.map((user) => ({
        id: user.id,
        username: user.username,
        role: user.role,
        createdAt: user.createdAt,
        disabledAt: user.disabledAt,
      }));
    },
    /** Never leaves the installation without an active administrator. */
    updateUser(
      id: string,
      change: { role?: PanelRole; disabled?: boolean },
      now: number,
    ): Promise<UpdateUserResult> {
      return serialized(async () => {
        const saved = current();
        const user = saved.users.find((candidate) => candidate.id === id);
        if (!user) return "not_found";
        const next: StoredUser = { ...user };
        if (change.role) next.role = change.role;
        if (
          change.disabled !== undefined &&
          change.disabled !== (user.disabledAt !== null)
        ) {
          next.disabledAt = change.disabled ? now : null;
          next.epoch++;
        }
        const users = saved.users.map((candidate) =>
          candidate.id === id ? next : candidate,
        );
        if (!activeAdmins({ ...saved, users }).length) return "last_admin";
        await save({ ...saved, users });
        return "saved";
      });
    },
    /** Replaces a password and ends that account's sessions. */
    setPassword(id: string, password: string): Promise<"saved" | "not_found"> {
      return serialized(async () => {
        if (!validPassword(password))
          throw new Error("Invalid password length.");
        const saved = current();
        if (!saved.users.some((user) => user.id === id)) return "not_found";
        const passwordHash = await hashPassword(password);
        const latest = current();
        const users = latest.users.map((user) =>
          user.id === id
            ? { ...user, passwordHash, epoch: user.epoch + 1 }
            : user,
        );
        await save({ ...latest, users });
        return "saved";
      });
    },
    async changePassword(
      id: string,
      currentPassword: string,
      password: string,
    ): Promise<"saved" | "incorrect_password" | "not_found"> {
      const user = this.identity(id);
      if (!user) return "not_found";
      if (!(await this.verify(user.username, currentPassword)))
        return "incorrect_password";
      return this.setPassword(id, password);
    },
    createInvitation(
      createdBy: string,
      invitationRole: PanelRole,
      now: number,
    ): Promise<{ id: string; token: string; expiresAt: number }> {
      return serialized(async () => {
        const saved = current();
        const value = randomBytes(32).toString("hex");
        const invitation: StoredInvitation = {
          id: randomUUID(),
          tokenDigest: digest(value),
          role: invitationRole,
          createdBy,
          createdAt: now,
          expiresAt: now + INVITATION_LIFETIME_MS,
          usedAt: null,
          usedBy: null,
          revokedAt: null,
        };
        await save({
          ...saved,
          invitations: [...prune(saved.invitations, now), invitation],
        });
        return {
          id: invitation.id,
          token: value,
          expiresAt: invitation.expiresAt,
        };
      });
    },
    invitations(now: number): PanelInvitationSummary[] {
      return current()
        .invitations.map((invitation) => ({
          id: invitation.id,
          role: invitation.role,
          createdBy: invitation.createdBy,
          createdAt: invitation.createdAt,
          expiresAt: invitation.expiresAt,
          status: invitationStatus(invitation, now),
          usedBy: invitation.usedBy,
        }))
        .reverse();
    },
    revokeInvitation(id: string, now: number): Promise<boolean> {
      return serialized(async () => {
        const saved = current();
        const invitation = saved.invitations.find((entry) => entry.id === id);
        if (!invitation || invitationStatus(invitation, now) !== "pending")
          return false;
        await save({
          ...saved,
          invitations: saved.invitations.map((entry) =>
            entry.id === id ? { ...entry, revokedAt: now } : entry,
          ),
        });
        return true;
      });
    },
    /** The role a pending invitation grants, without revealing anything else. */
    invitationRole(submitted: string, now: number): PanelRole | undefined {
      if (!ready || !state) return undefined;
      return findInvitation(submitted, now)?.role;
    },
    acceptInvitation(
      submitted: string,
      username: string,
      password: string,
      now: number,
    ): Promise<AcceptInvitationResult> {
      return serialized(async () => {
        if (!validPassword(password) || !validUsername(username))
          throw new Error("Invalid account.");
        if (!ready || !state) return "invalid_invitation";
        if (!findInvitation(submitted, now)) return "invalid_invitation";
        if (nameTaken(username)) return "username_taken";
        if (current().users.length >= MAX_USERS) return "user_limit";
        const passwordHash = await hashPassword(password);
        // Recheck after hashing; the invitation may have been revoked meanwhile.
        const invitation = findInvitation(submitted, now);
        if (!invitation) return "invalid_invitation";
        if (nameTaken(username)) return "username_taken";
        const user = newUser(username, passwordHash, invitation.role, now);
        const saved = current();
        await save({
          ...saved,
          users: [...saved.users, user],
          invitations: saved.invitations.map((entry) =>
            entry.id === invitation.id
              ? { ...entry, usedAt: now, usedBy: user.id }
              : entry,
          ),
        });
        return identity(user);
      });
    },
  };
}
