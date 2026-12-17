"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import CrmAccessGuard from "../CrmAccessGuard";
import { supabase } from "../../../lib/supabaseClient";
import { resolveOperationsWorkspaceRoute } from "../../../lib/workspace-routing";

type FollowUpStatus = "OPEN" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
type FollowUpPriority = "LOW" | "NORMAL" | "HIGH";
type FollowUp = {
  id: string;
  customer_id: string | null;
  customer_name_snapshot: string;
  customer_account_number: number | null;
  title: string;
  details: string;
  due_date: string | null;
  priority: FollowUpPriority;
  status: FollowUpStatus;
  created_by: string | null;
  created_by_name: string;
  created_by_email: string | null;
  assignee_id: string | null;
  assignee_name: string | null;
  assignee_email: string | null;
  assigned_at: string | null;
  created_at: string;
  updated_at: string;
};
type PageMeta = { total: number; offset: number; limit: number; hasMore: boolean; nextOffset: number | null };
type Assignee = { id: string; name: string; email: string | null };
const emptyPage = (): PageMeta => ({ total: 0, offset: 0, limit: 50, hasMore: false, nextOffset: null });

function dateOnlyLabel(value: string | null) {
  if (!value) return "No due date";
  const date = new Date(`${value}T12:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function isOverdue(task: FollowUp) {
  if (!task.due_date || task.status === "COMPLETED" || task.status === "CANCELLED") return false;
  return task.due_date < new Date().toISOString().slice(0, 10);
}

function FollowUpWorklist() {
  const router = useRouter();
  const [tasks, setTasks] = useState<FollowUp[]>([]);
  const [page, setPage] = useState<PageMeta>(emptyPage());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [returningToWorkspace, setReturningToWorkspace] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [assignees, setAssignees] = useState<Assignee[]>([]);

  const getToken = useCallback(async () => {
    const { data, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !data.session?.access_token) throw new Error("Your session has expired. Sign in again and retry.");
    return data.session.access_token;
  }, []);

  const loadFirstPage = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = await getToken();
      const response = await fetch("/api/admin/crm?view=open_followups&offset=0&limit=50", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Follow-up worklist could not be loaded.");
      setTasks(Array.isArray(payload.followups) ? payload.followups as FollowUp[] : []);
      setPage({ total: Number(payload.total) || 0, offset: Number(payload.offset) || 0, limit: Number(payload.limit) || 50, hasMore: Boolean(payload.hasMore), nextOffset: typeof payload.nextOffset === "number" ? payload.nextOffset : null });
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Follow-up worklist could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [getToken]);

  useEffect(() => { void loadFirstPage(); }, [loadFirstPage, refreshKey]);

  useEffect(() => {
    void (async () => {
      try {
        const token = await getToken();
        const response = await fetch("/api/admin/crm?view=assignees", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Assignee directory could not be loaded.");
        setAssignees(Array.isArray(payload.assignees) ? payload.assignees as Assignee[] : []);
      } catch (loadError) {
        setError(loadError instanceof Error ? loadError.message : "Assignee directory could not be loaded.");
      }
    })();
  }, [getToken]);

  const loadMore = async () => {
    if (loading || !page.hasMore || page.nextOffset === null) return;
    setLoading(true);
    setError(null);
    try {
      const token = await getToken();
      const response = await fetch(`/api/admin/crm?view=open_followups&offset=${page.nextOffset}&limit=${page.limit}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Older follow-up tasks could not be loaded.");
      const rows = Array.isArray(payload.followups) ? payload.followups as FollowUp[] : [];
      setTasks((current) => {
        const merged = new Map(current.map((task) => [task.id, task]));
        rows.forEach((task) => merged.set(task.id, task));
        return Array.from(merged.values());
      });
      setPage({ total: Number(payload.total) || page.total, offset: Number(payload.offset) || page.nextOffset!, limit: Number(payload.limit) || page.limit, hasMore: Boolean(payload.hasMore), nextOffset: typeof payload.nextOffset === "number" ? payload.nextOffset : null });
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Older follow-up tasks could not be loaded.");
    } finally {
      setLoading(false);
    }
  };

  const changeStatus = async (taskId: string, status: FollowUpStatus) => {
    setBusyTaskId(taskId);
    setError(null);
    try {
      const token = await getToken();
      const response = await fetch("/api/admin/crm", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update_followup_status", follow_up_id: taskId, status }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Task status could not be updated.");
      setRefreshKey((value) => value + 1);
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : "Task status could not be updated.");
    } finally {
      setBusyTaskId(null);
    }
  };

  const assignTask = async (taskId: string, assigneeId: string) => {
    setBusyTaskId(taskId);
    setError(null);
    try {
      const token = await getToken();
      const response = await fetch("/api/admin/crm", { method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ action: "assign_followup", follow_up_id: taskId, assignee_id: assigneeId || null }) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Task owner could not be updated.");
      setRefreshKey((value) => value + 1);
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : "Task owner could not be updated.");
    } finally {
      setBusyTaskId(null);
    }
  };

  const returnToPreviousWorkspace = async () => {
    setReturningToWorkspace(true);
    try {
      router.replace(await resolveOperationsWorkspaceRoute());
    } finally {
      setReturningToWorkspace(false);
    }
  };

  return (
    <main style={{ minHeight: "100vh", padding: "1.25rem", background: "#f1f5f9" }}>
      <div style={{ maxWidth: 1400, margin: "0 auto" }}>
        <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap", marginBottom: "1rem" }}>
          <div>
            <h1 style={{ margin: 0, color: "#123554", fontSize: "1.6rem" }}>Global follow-up worklist</h1>
            <p style={{ margin: ".3rem 0 0", color: "#64748b" }}>Open and in-progress CRM tasks, ordered by due date. Created by and owner are tracked separately.</p>
          </div>
          <div style={{ display: "flex", gap: ".5rem", flexWrap: "wrap" }}>
            <button type="button" className="pa-secondary-btn" disabled={returningToWorkspace} onClick={() => void returnToPreviousWorkspace()}>{returningToWorkspace ? "Opening workspace…" : "Back to Admin"}</button>
            <button type="button" className="pa-secondary-btn" onClick={() => router.push("/crm")}>Customer CRM</button>
            <button type="button" className="pa-secondary-btn" disabled={loading} onClick={() => setRefreshKey((value) => value + 1)}>{loading ? "Refreshing…" : "Refresh"}</button>
          </div>
        </header>

        <section className="caribex-crm-panel">
          <div className="caribex-crm-panel-heading">
            <div><h4>Open tasks</h4><p>{tasks.length} loaded of {page.total}</p></div>
            <span>{page.total} total</span>
          </div>
          {error && <div className="caribex-crm-feedback is-error" role="alert">{error}</div>}
          {loading && <p className="caribex-crm-loading" role="status">Loading follow-up tasks…</p>}
          {!loading && !error && tasks.length === 0 && <p className="caribex-crm-empty">There are no open follow-up tasks.</p>}
          {tasks.length > 0 && <div className="caribex-crm-table-wrap">
            <table className="caribex-crm-table" style={{ minWidth: 1050 }}>
              <thead><tr><th>Task</th><th>Customer</th><th>Due date</th><th>Priority</th><th>Created by</th><th>Owner</th><th>Status</th></tr></thead>
              <tbody>{tasks.map((task) => <tr key={task.id}>
                <td style={{ whiteSpace: "normal", minWidth: 250 }}><strong>{task.title}</strong>{task.details && <div style={{ marginTop: ".25rem", color: "#64748b", whiteSpace: "pre-wrap" }}>{task.details}</div>}</td>
                <td style={{ whiteSpace: "normal" }}><strong>{task.customer_name_snapshot || "Customer record unavailable"}</strong><div style={{ color: "#64748b", fontSize: ".72rem" }}>{task.customer_account_number == null ? "" : `Account #${task.customer_account_number}`}</div></td>
                <td className={isOverdue(task) ? "is-alert" : ""}>{dateOnlyLabel(task.due_date)}{isOverdue(task) && <div style={{ fontSize: ".68rem" }}>Overdue</div>}</td>
                <td><span className={`caribex-crm-status ${task.priority === "HIGH" ? "is-alert" : ""}`}>{task.priority}</span></td>
                <td style={{ whiteSpace: "normal" }}>{task.created_by_name || "Unknown"}{task.created_by_email && <div style={{ color: "#64748b", fontSize: ".72rem" }}>{task.created_by_email}</div>}</td>
                <td><select aria-label={`Owner for ${task.title}`} value={task.assignee_id || ""} disabled={busyTaskId === task.id} onChange={(event) => void assignTask(task.id, event.target.value)} style={{ minWidth: 150, padding: ".45rem", border: "1px solid #cbd5e1", borderRadius: ".5rem", background: "#fff" }}><option value="">Unassigned</option>{assignees.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></td>
                <td><select aria-label={`Status for ${task.title}`} value={task.status} disabled={busyTaskId === task.id} onChange={(event) => void changeStatus(task.id, event.target.value as FollowUpStatus)} style={{ minWidth: 140, padding: ".45rem", border: "1px solid #cbd5e1", borderRadius: ".5rem", background: "#fff" }}><option value="OPEN">Open</option><option value="IN_PROGRESS">In progress</option><option value="COMPLETED">Completed</option><option value="CANCELLED">Cancelled</option></select></td>
              </tr>)}</tbody>
            </table>
          </div>}
          {page.hasMore && <div style={{ display: "flex", justifyContent: "center", paddingTop: "1rem" }}><button type="button" className="pa-secondary-btn" disabled={loading} onClick={() => void loadMore()}>{loading ? "Loading…" : "Load older follow-ups"}</button></div>}
        </section>
      </div>
    </main>
  );
}

export default function FollowUpWorklistPage() {
  return <CrmAccessGuard><FollowUpWorklist /></CrmAccessGuard>;
}
