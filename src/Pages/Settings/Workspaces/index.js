const { useState, useEffect, useCallback } = React;
import Authentication from "../../../Authentication/Auth";
import { t } from "../../../i18n/index.js";
import { cmpSlug } from "../../../Functions/cmpPlatform.js";
import API from "../../../API/api.js";
import { CurrentPageLoading } from "../../../Components/widget/Loading";
import SideNav from "../../../Components/Header/SideNav";
import { reportsLinks } from "../../../Components/Header/SideNavLinks";
import StickyPageTitle from "../../../Components/Header/Sticky";
import "../Style.css";
import appStorage from '../../../Functions/storage.js';

const Link = window.ReactRouterDOM.Link;

/**
 * Get current organisation ID
 */
function getCurrentOrgId() {
    try {
        const orgRaw = appStorage.getItem("organisation");
        if (orgRaw) {
            const org = JSON.parse(orgRaw);
            return org?.id || null;
        }
    } catch {
        /* ignore */
    }
    return null;
}


/**
 * Validate email format
 */
function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// Two-label TLDs that cannot stand alone as a registered domain — e.g.
// "co.za" or "co.uk" are TLD pairs, not real domain names. Accepting them
// would let bare TLD fragments into the workspace domain list.
const BARE_TLD_PAIRS = new Set([
    "co.uk","co.za","co.nz","co.jp","co.in","co.id","co.ke","co.tz","co.ug",
    "co.ao","co.bw","co.mz","co.zw","com.au","com.br","com.ar","com.mx",
    "com.ng","com.gh","com.sg","net.au","org.au","org.uk","gov.uk","ac.uk",
    "ne.jp","or.jp","go.jp","ed.jp","lg.jp",
]);

function isValidDomain(domain) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9-_.]*\.[a-zA-Z]{2,}$/.test(domain)) return false;
    // Reject bare TLD pairs (e.g. co.za — valid format but not a registrable domain)
    const lower = domain.toLowerCase();
    if (BARE_TLD_PAIRS.has(lower)) return false;
    // Must have a non-empty SLD (the part before the TLD/TLD-pair)
    const parts = lower.split(".");
    if (parts.length < 2 || parts[0].length < 2) return false;
    return true;
}

export default function Workspaces() {
    document.title = "Client Workspaces | Settings | Intastellar Consents | CMP";

    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [workspaces, setWorkspaces] = useState([]);
    const [showCreateModal, setShowCreateModal] = useState(false);
    const [modalWorkspace, setModalWorkspace] = useState(null);

    // Form fields
    const [editName, setEditName] = useState("");
    const [editDescription, setEditDescription] = useState("");
    const [editDomains, setEditDomains] = useState([]);
    const [newDomain, setNewDomain] = useState("");
    const [editUsers, setEditUsers] = useState([]);
    const [newUserEmail, setNewUserEmail] = useState("");

    const [modalError, setModalError] = useState(null);
    const [pending, setPending] = useState(null);
    const [deleteConfirm, setDeleteConfirm] = useState(false);
    const [successMessage, setSuccessMessage] = useState(null);

    const orgId = getCurrentOrgId();

    // Load workspaces from backend on mount
    useEffect(() => {
        const id = Authentication.getOrganisation();
        if (!id) {
            setLoading(false);
            setLoadError("No organisation found. Please log in again.");
            return;
        }
        setLoadError(null);
        fetch(API.workspaces.list.url, {
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": String(id),
                "Content-Type": "application/json",
            },
        })
            .then(async (res) => {
                const data = await res.json();
                if (!res.ok) {
                    throw new Error(data?.error || `Server error (${res.status})`);
                }
                return data;
            })
            .then((data) => {
                const loaded = data.workspaces || [];
                setWorkspaces(loaded);
            })
            .catch((err) => {
                console.error("[Workspaces] load failed:", err);
                setLoadError(err.message || "Failed to load workspaces.");
                setWorkspaces([]);
            })
            .finally(() => setLoading(false));
    }, []);

    const closeModal = useCallback(() => {
        setShowCreateModal(false);
        setModalWorkspace(null);
        setEditName("");
        setEditDescription("");
        setEditDomains([]);
        setNewDomain("");
        setEditUsers([]);
        setNewUserEmail("");
        setModalError(null);
        setPending(null);
        setDeleteConfirm(false);
    }, []);

    // Escape key handler
    useEffect(() => {
        if (!showCreateModal && !modalWorkspace) return undefined;
        const onKey = (e) => {
            if (e.key === "Escape") closeModal();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [showCreateModal, modalWorkspace, closeModal]);

    function openCreateModal() {
        setShowCreateModal(true);
        setEditName("");
        setEditDescription("");
        setEditDomains([]);
        setNewDomain("");
        setEditUsers([]);
        setNewUserEmail("");
        setModalError(null);
        setPending(null);
    }

    function openEditModal(workspace) {
        setModalWorkspace(workspace);
        setEditName(workspace?.name ?? "");
        setEditDescription(workspace?.description ?? "");
        setEditDomains(workspace?.domains ?? []);
        setNewDomain("");
        setEditUsers(workspace?.users ?? []);
        setNewUserEmail("");
        setModalError(null);
        setDeleteConfirm(false);
        setPending(null);
    }

    function canManageWorkspaces() {
        const role = Authentication.getCurrentOrganisationRole();
        return role === "admin" || role === "super-admin";
    }

    // Domain management
    function addDomain() {
        const domain = newDomain.trim().toLowerCase();
        if (!domain) {
            setModalError("Enter a domain.");
            return;
        }
        if (!isValidDomain(domain)) {
            setModalError("Enter a valid domain (e.g., client-site.com).");
            return;
        }
        if (editDomains.some((d) => d.domain.toLowerCase() === domain)) {
            setModalError("This domain has already been added.");
            return;
        }
        // Check across all workspaces for duplicate domains
        const allExistingDomains = workspaces
            .filter((ws) => !modalWorkspace || ws.id !== modalWorkspace.id)
            .flatMap((ws) => ws.domains || [])
            .map((d) => d.domain.toLowerCase());
        if (allExistingDomains.includes(domain)) {
            setModalError("This domain is already assigned to another workspace.");
            return;
        }

        const isPrimary = editDomains.length === 0;
        setEditDomains([...editDomains, { domain, isPrimary, addedAt: new Date().toISOString() }]);
        setNewDomain("");
        setModalError(null);
    }

    function removeDomain(domain) {
        const updated = editDomains.filter((d) => d.domain.toLowerCase() !== domain.toLowerCase());
        // If we removed the primary, make the first remaining one primary
        if (updated.length > 0 && !updated.some((d) => d.isPrimary)) {
            updated[0].isPrimary = true;
        }
        setEditDomains(updated);
    }

    function setPrimaryDomain(domain) {
        setEditDomains(
            editDomains.map((d) => ({
                ...d,
                isPrimary: d.domain.toLowerCase() === domain.toLowerCase(),
            }))
        );
    }

    // User management
    function addUser() {
        const email = newUserEmail.trim().toLowerCase();
        if (!email) {
            setModalError("Enter an email address.");
            return;
        }
        if (!isValidEmail(email)) {
            setModalError("Enter a valid email address.");
            return;
        }
        if (editUsers.some((u) => u.email.toLowerCase() === email)) {
            setModalError("This user has already been added.");
            return;
        }
        setEditUsers([...editUsers, { email, addedAt: new Date().toISOString() }]);
        setNewUserEmail("");
        setModalError(null);
    }

    function removeUser(email) {
        setEditUsers(editUsers.filter((u) => u.email.toLowerCase() !== email.toLowerCase()));
    }

    async function handleCreate(e) {
        e.preventDefault();
        const name = editName.trim();

        if (!name) {
            setModalError("Enter a workspace name.");
            return;
        }
        if (editDomains.length === 0) {
            setModalError("Add at least one domain to the workspace.");
            return;
        }

        setModalError(null);
        setPending("create");

        try {
            const res = await fetch(API.workspaces.create.url, {
                method: "POST",
                headers: {
                    "Authorization": Authentication.getToken(),
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    name,
                    description: editDescription.trim(),
                    organisationId: orgId,
                    domains: editDomains,
                    users: editUsers,
                }),
            });
            const data = await res.json();

            if (!res.ok) {
                setModalError(data.error || "Failed to create workspace.");
                setPending(null);
                return;
            }

            setWorkspaces((prev) => [...prev, data.workspace]);
            setPending(null);
            closeModal();
            setSuccessMessage("Workspace created successfully.");
            setTimeout(() => setSuccessMessage(null), 3000);
        } catch {
            setModalError("Network error. Please try again.");
            setPending(null);
        }
    }

    async function handleSave(e) {
        e.preventDefault();
        if (!modalWorkspace) return;

        const name = editName.trim();

        if (!name) {
            setModalError("Enter a workspace name.");
            return;
        }
        if (editDomains.length === 0) {
            setModalError("Add at least one domain to the workspace.");
            return;
        }

        setModalError(null);
        setDeleteConfirm(false);
        setPending("save");

        try {
            const res = await fetch(API.workspaces.update.url, {
                method: "POST",
                headers: {
                    "Authorization": Authentication.getToken(),
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    workspaceId: modalWorkspace.id,
                    name,
                    description: editDescription.trim(),
                    organisationId: orgId,
                    domains: editDomains,
                    users: editUsers,
                }),
            });
            const data = await res.json();

            if (!res.ok) {
                setModalError(data.error || "Failed to update workspace.");
                setPending(null);
                return;
            }

            setWorkspaces((prev) =>
                prev.map((ws) => ws.id === modalWorkspace.id ? data.workspace : ws)
            );
            setPending(null);
            closeModal();
            setSuccessMessage("Workspace updated successfully.");
            setTimeout(() => setSuccessMessage(null), 3000);
        } catch {
            setModalError("Network error. Please try again.");
            setPending(null);
        }
    }

    async function handleDelete() {
        if (!modalWorkspace) return;
        setModalError(null);
        setPending("delete");

        try {
            const res = await fetch(API.workspaces.delete.url, {
                method: "POST",
                headers: {
                    "Authorization": Authentication.getToken(),
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    workspaceId: modalWorkspace.id,
                    organisationId: orgId,
                }),
            });
            const data = await res.json();

            if (!res.ok) {
                setModalError(data.error || "Failed to delete workspace.");
                setPending(null);
                return;
            }

            setWorkspaces((prev) => prev.filter((ws) => ws.id !== modalWorkspace.id));
            setPending(null);
            closeModal();
            setSuccessMessage("Workspace deleted.");
            setTimeout(() => setSuccessMessage(null), 3000);
        } catch {
            setModalError("Network error. Please try again.");
            setPending(null);
        }
    }

    // Get primary domain for display
    function getPrimaryDomain(ws) {
        const primary = ws.domains?.find((d) => d.isPrimary);
        return primary?.domain || ws.domains?.[0]?.domain || ws.domain || "—";
    }

    return (
        <>
            <SideNav links={reportsLinks} title="Settings" />
            <main className="dashboard-content settings-subpage settings-subpage--wide">
                <StickyPageTitle title="Client Workspaces" />
                <Link className="settings-subpage__back" to="/settings">
                    ← Back to settings
                </Link>

                {successMessage && (
                    <p className="settings-subpage__status">{successMessage}</p>
                )}

                {canManageWorkspaces() ? (
                    <div className="settings-subpage__toolbar">
                        <p
                            className="settings-subpage__intro"
                            style={{ margin: 0, flex: "1 1 280px" }}
                        >
                            Manage client workspaces for your agency. Each workspace can contain
                            multiple domains for clients with multiple sites.
                        </p>
                        <button className="cta" onClick={openCreateModal}>
                            Create workspace
                        </button>
                    </div>
                ) : (
                    <p className="settings-subpage__intro">
                        Client workspaces managed by your agency. Contact an admin to add or
                        modify workspaces.
                    </p>
                )}

                <div className="settings-table-wrap">
                    {loading ? (
                        <CurrentPageLoading />
                    ) : loadError ? (
                        <p className="settings-subpage__status settings-subpage__status--error">{loadError}</p>
                    ) : workspaces.length === 0 ? (
                        <p className="settings-subpage__empty">No workspaces yet. Create one to get started.</p>
                    ) : (
                        <table className="settings-table">
                            <thead>
                                <tr>
                                    <th>Name</th>
                                    <th>Domains</th>
                                    <th>Users</th>
                                    <th>Description</th>
                                    <th style={{ width: 140 }}>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {workspaces.map((ws) => (
                                    <tr key={ws.id}>
                                        <td>{ws.name}</td>
                                        <td>
                                            <div className="settings-workspace__domains-cell">
                                                <span className="settings-workspace__domain">
                                                    {getPrimaryDomain(ws)}
                                                </span>
                                                {(ws.domains?.length || 0) > 1 && (
                                                    <span className="settings-workspace__domain-count">
                                                        +{ws.domains.length - 1} more
                                                    </span>
                                                )}
                                            </div>
                                        </td>
                                        <td>
                                            <span className="settings-workspace__user-count">
                                                {ws.users?.length || 0} user{(ws.users?.length || 0) !== 1 ? "s" : ""}
                                            </span>
                                        </td>
                                        <td>
                                            <span className="settings-workspace__description">
                                                {ws.description || "—"}
                                            </span>
                                        </td>
                                        <td>
                                            {canManageWorkspaces() ? (
                                                <button
                                                    type="button"
                                                    className="cta"
                                                    onClick={() => openEditModal(ws)}
                                                >
                                                    Edit
                                                </button>
                                            ) : (
                                                <span style={{ color: "rgba(180,180,180,0.6)" }}>
                                                    —
                                                </span>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
            </main>

            {/* Create Modal */}
            {showCreateModal && (
                <div
                    className="settings-blacklist-modal"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="ws-create-modal-title"
                    onClick={(e) => {
                        if (e.target === e.currentTarget) closeModal();
                    }}
                >
                    <div className="settings-blacklist-modal__card settings-blacklist-modal__card--wide">
                        <h2 id="ws-create-modal-title">Create workspace</h2>
                        <form onSubmit={handleCreate}>
                            <div className="settings-org-modal__field-block">
                                <label
                                    className="settings-org-modal__label"
                                    htmlFor="ws-create-name"
                                >
                                    Workspace name
                                </label>
                                <input
                                    id="ws-create-name"
                                    className="settings-org-modal__text-input"
                                    type="text"
                                    placeholder="e.g., Acme Corp"
                                    value={editName}
                                    onChange={(e) => setEditName(e.target.value)}
                                    autoComplete="off"
                                    disabled={!!pending}
                                />
                            </div>
                            <div className="settings-org-modal__field-block">
                                <label
                                    className="settings-org-modal__label"
                                    htmlFor="ws-create-desc"
                                >
                                    Description (optional)
                                </label>
                                <input
                                    id="ws-create-desc"
                                    className="settings-org-modal__text-input"
                                    type="text"
                                    placeholder="e.g., All websites for Acme Corp"
                                    value={editDescription}
                                    onChange={(e) => setEditDescription(e.target.value)}
                                    autoComplete="off"
                                    disabled={!!pending}
                                />
                            </div>

                            <div className="settings-workspace__domains-section">
                                <label className="settings-org-modal__label">
                                    Domains
                                </label>
                                <div className="settings-workspace__domains-add">
                                    <input
                                        type="text"
                                        className="settings-org-modal__text-input settings-workspace__domain-input"
                                        placeholder="e.g., client-site.com"
                                        value={newDomain}
                                        onChange={(e) => setNewDomain(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter") {
                                                e.preventDefault();
                                                addDomain();
                                            }
                                        }}
                                        disabled={!!pending}
                                    />
                                    <button
                                        type="button"
                                        className="settings-workspace__add-domain-btn"
                                        onClick={addDomain}
                                        disabled={!!pending}
                                    >
                                        Add
                                    </button>
                                </div>
                                <p className="settings-workspace__hint">
                                    {t("Domain ownership is verified under Domains → Verify domains, once for the whole organisation.")}{" "}
                                    <Link to={`/${cmpSlug(localStorage.getItem("platform"))}/domains/verify`}>{t("Verify domains")}</Link>
                                </p>
                                {editDomains.length > 0 ? (
                                    <ul className="settings-workspace__domains-list">
                                        {editDomains.map((d) => {
                                            return (
                                                <li key={d.domain} className="settings-workspace__domain-item">
                                                    <div className="settings-workspace__domain-info">
                                                        <span className="settings-workspace__domain-name">{d.domain}</span>
                                                        {d.isPrimary && (
                                                            <span className="settings-workspace__primary-badge">Primary</span>
                                                        )}
                                                    </div>
                                                    <div className="settings-workspace__domain-actions">
                                                        {!d.isPrimary && (
                                                            <button
                                                                type="button"
                                                                className="settings-workspace__set-primary-btn"
                                                                onClick={() => setPrimaryDomain(d.domain)}
                                                                disabled={!!pending}
                                                                title="Set as primary"
                                                            >
                                                                Set primary
                                                            </button>
                                                        )}
                                                        <button
                                                            type="button"
                                                            className="settings-workspace__remove-domain-btn"
                                                            onClick={() => removeDomain(d.domain)}
                                                            disabled={!!pending}
                                                            title="Remove domain"
                                                        >
                                                            ×
                                                        </button>
                                                    </div>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                ) : (
                                    <p className="settings-workspace__no-domains">
                                        No domains added yet. Add at least one domain above.
                                    </p>
                                )}
                            </div>
                            <div className="settings-workspace__users-section">
                                <label className="settings-org-modal__label">
                                    Users
                                </label>
                                <div className="settings-workspace__users-add">
                                    <input
                                        type="email"
                                        className="settings-org-modal__text-input settings-workspace__user-input"
                                        placeholder="user@example.com"
                                        value={newUserEmail}
                                        onChange={(e) => setNewUserEmail(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter") {
                                                e.preventDefault();
                                                addUser();
                                            }
                                        }}
                                        disabled={!!pending}
                                    />
                                    <button
                                        type="button"
                                        className="settings-workspace__add-user-btn"
                                        onClick={addUser}
                                        disabled={!!pending}
                                    >
                                        Add
                                    </button>
                                </div>
                                {editUsers.length > 0 ? (
                                    <ul className="settings-workspace__users-list">
                                        {editUsers.map((user) => (
                                            <li key={user.email} className="settings-workspace__user-item">
                                                <span className="settings-workspace__user-email">{user.email}</span>
                                                <button
                                                    type="button"
                                                    className="settings-workspace__remove-user-btn"
                                                    onClick={() => removeUser(user.email)}
                                                    disabled={!!pending}
                                                    title="Remove user"
                                                >
                                                    ×
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p className="settings-workspace__no-users">
                                        No users added yet. Add users by email above.
                                    </p>
                                )}
                            </div>

                            {modalError && (
                                <p
                                    className="settings-subpage__status settings-subpage__status--error"
                                    style={{ marginBottom: 14, fontSize: "var(--text-xs)" }}
                                >
                                    {modalError}
                                </p>
                            )}
                            <div className="settings-blacklist-modal__actions">
                                <button
                                    type="button"
                                    className="settings-blacklist-modal__btn"
                                    onClick={closeModal}
                                    disabled={!!pending}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="settings-blacklist-modal__btn settings-blacklist-modal__btn--primary"
                                    disabled={!!pending}
                                >
                                    {pending === "create" ? "Creating…" : "Create workspace"}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Edit Modal */}
            {modalWorkspace && (
                <div
                    className="settings-blacklist-modal"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="ws-edit-modal-title"
                    onClick={(e) => {
                        if (e.target === e.currentTarget) closeModal();
                    }}
                >
                    <div className="settings-blacklist-modal__card settings-blacklist-modal__card--wide">
                        <h2 id="ws-edit-modal-title">Edit workspace</h2>
                        <form onSubmit={handleSave}>
                            <div className="settings-org-modal__field-block">
                                <label
                                    className="settings-org-modal__label"
                                    htmlFor="ws-edit-name"
                                >
                                    Workspace name
                                </label>
                                <input
                                    id="ws-edit-name"
                                    className="settings-org-modal__text-input"
                                    type="text"
                                    value={editName}
                                    onChange={(e) => setEditName(e.target.value)}
                                    autoComplete="off"
                                    disabled={!!pending}
                                />
                            </div>
                            <div className="settings-org-modal__field-block">
                                <label
                                    className="settings-org-modal__label"
                                    htmlFor="ws-edit-desc"
                                >
                                    Description (optional)
                                </label>
                                <input
                                    id="ws-edit-desc"
                                    className="settings-org-modal__text-input"
                                    type="text"
                                    value={editDescription}
                                    onChange={(e) => setEditDescription(e.target.value)}
                                    autoComplete="off"
                                    disabled={!!pending}
                                />
                            </div>

                            <div className="settings-workspace__domains-section">
                                <label className="settings-org-modal__label">
                                    Domains
                                </label>
                                <div className="settings-workspace__domains-add">
                                    <input
                                        type="text"
                                        className="settings-org-modal__text-input settings-workspace__domain-input"
                                        placeholder="e.g., client-site.com"
                                        value={newDomain}
                                        onChange={(e) => setNewDomain(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter") {
                                                e.preventDefault();
                                                addDomain();
                                            }
                                        }}
                                        disabled={!!pending}
                                    />
                                    <button
                                        type="button"
                                        className="settings-workspace__add-domain-btn"
                                        onClick={addDomain}
                                        disabled={!!pending}
                                    >
                                        Add
                                    </button>
                                </div>
                                <p className="settings-workspace__hint">
                                    {t("Domain ownership is verified under Domains → Verify domains, once for the whole organisation.")}{" "}
                                    <Link to={`/${cmpSlug(localStorage.getItem("platform"))}/domains/verify`}>{t("Verify domains")}</Link>
                                </p>
                                {editDomains.length > 0 ? (
                                    <ul className="settings-workspace__domains-list">
                                        {editDomains.map((d) => {
                                            return (
                                                <li key={d.domain} className="settings-workspace__domain-item">
                                                    <div className="settings-workspace__domain-info">
                                                        <span className="settings-workspace__domain-name">{d.domain}</span>
                                                        {d.isPrimary && (
                                                            <span className="settings-workspace__primary-badge">Primary</span>
                                                        )}
                                                    </div>
                                                    <div className="settings-workspace__domain-actions">
                                                        {!d.isPrimary && (
                                                            <button
                                                                type="button"
                                                                className="settings-workspace__set-primary-btn"
                                                                onClick={() => setPrimaryDomain(d.domain)}
                                                                disabled={!!pending}
                                                                title="Set as primary"
                                                            >
                                                                Set primary
                                                            </button>
                                                        )}
                                                        <button
                                                            type="button"
                                                            className="settings-workspace__remove-domain-btn"
                                                            onClick={() => removeDomain(d.domain)}
                                                            disabled={!!pending}
                                                            title="Remove domain"
                                                        >
                                                            ×
                                                        </button>
                                                    </div>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                ) : (
                                    <p className="settings-workspace__no-domains">
                                        No domains added yet. Add at least one domain above.
                                    </p>
                                )}
                            </div>
                            <div className="settings-workspace__users-section">
                                <label className="settings-org-modal__label">
                                    Users
                                </label>
                                <div className="settings-workspace__users-add">
                                    <input
                                        type="email"
                                        className="settings-org-modal__text-input settings-workspace__user-input"
                                        placeholder="user@example.com"
                                        value={newUserEmail}
                                        onChange={(e) => setNewUserEmail(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter") {
                                                e.preventDefault();
                                                addUser();
                                            }
                                        }}
                                        disabled={!!pending}
                                    />
                                    <button
                                        type="button"
                                        className="settings-workspace__add-user-btn"
                                        onClick={addUser}
                                        disabled={!!pending}
                                    >
                                        Add
                                    </button>
                                </div>
                                {editUsers.length > 0 ? (
                                    <ul className="settings-workspace__users-list">
                                        {editUsers.map((user) => (
                                            <li key={user.email} className="settings-workspace__user-item">
                                                <span className="settings-workspace__user-email">{user.email}</span>
                                                <button
                                                    type="button"
                                                    className="settings-workspace__remove-user-btn"
                                                    onClick={() => removeUser(user.email)}
                                                    disabled={!!pending}
                                                    title="Remove user"
                                                >
                                                    ×
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p className="settings-workspace__no-users">
                                        No users added yet. Add users by email above.
                                    </p>
                                )}
                            </div>

                            {modalError && (
                                <p
                                    className="settings-subpage__status settings-subpage__status--error"
                                    style={{ marginBottom: 14, fontSize: "var(--text-xs)" }}
                                >
                                    {modalError}
                                </p>
                            )}
                            <div className="settings-blacklist-modal__actions">
                                <button
                                    type="button"
                                    className="settings-blacklist-modal__btn"
                                    onClick={closeModal}
                                    disabled={!!pending}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="settings-blacklist-modal__btn settings-blacklist-modal__btn--primary"
                                    disabled={!!pending}
                                >
                                    {pending === "save" ? "Saving…" : "Save changes"}
                                </button>
                            </div>
                        </form>

                        <hr className="settings-org-modal__divider" />
                        <p className="settings-org-modal__danger-title">Danger zone</p>
                        <p className="settings-org-modal__danger-desc">
                            Deleting this workspace removes it and all its domains from your agency.
                            This action cannot be undone.
                        </p>
                        {!deleteConfirm ? (
                            <div className="settings-blacklist-modal__actions">
                                <button
                                    type="button"
                                    className="settings-blacklist-modal__btn settings-blacklist-modal__btn--danger"
                                    onClick={() => {
                                        setDeleteConfirm(true);
                                        setModalError(null);
                                    }}
                                    disabled={!!pending}
                                >
                                    Delete workspace
                                </button>
                            </div>
                        ) : (
                            <div className="settings-blacklist-modal__actions">
                                <button
                                    type="button"
                                    className="settings-blacklist-modal__btn"
                                    onClick={() => setDeleteConfirm(false)}
                                    disabled={!!pending}
                                >
                                    Cancel delete
                                </button>
                                <button
                                    type="button"
                                    className="settings-blacklist-modal__btn settings-blacklist-modal__btn--danger"
                                    onClick={handleDelete}
                                    disabled={!!pending}
                                >
                                    {pending === "delete"
                                        ? "Deleting…"
                                        : "Yes, delete permanently"}
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            )}

        </>
    );
}
