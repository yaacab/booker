"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, getActiveOrg, getToken, isWriteRole, trackClientEvent } from "@/lib/api";
import type { PerformerCalendarTarget, PerformerService } from "./types";

type ServiceTemplate = { id: string; title: string; category_code: string };
export type ServiceDraftPatch = Partial<Pick<PerformerService, "title" | "description" | "honorarium_rub">>;
export type ServiceDraftResult = { state: "saved" | "retry" | "check" | "conflict"; message?: string };
type ServiceScope = { orgId: string; role: string; token: string | null };
const sameBinding = (a: PerformerService, b: PerformerService) => a.resource_id === b.resource_id && a.resource_type === b.resource_type;
const matchesPatch = (row: PerformerService, patch: ServiceDraftPatch) => Object.entries(patch).every(([key, value]) => row[key as keyof ServiceDraftPatch] === value);


export function usePerformerServices(orgId: string, role: string) {
  const [services, setServices] = useState<PerformerService[]>([]);
  const [templates, setTemplates] = useState<ServiceTemplate[]>([]);
  const [targets, setTargets] = useState<PerformerCalendarTarget[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [templateBusy, setTemplateBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loadedScope, setLoadedScope] = useState<ServiceScope | null>(null);
  const scopeRef = useRef({ orgId, role });
  scopeRef.current = { orgId, role };
  const generation = useRef(0);
  const draftLock = useRef(false);
  const currentScope = useCallback((scope: ServiceScope) =>
    scopeRef.current.orgId === scope.orgId && scopeRef.current.role === scope.role &&
    getActiveOrg() === scope.orgId && getToken() === scope.token, []);


  const reload = useCallback(async () => {
    if (!orgId) return;
    const scope = { orgId, role, token: getToken() };
    const revision = ++generation.current;
    const current = () => generation.current === revision && currentScope(scope);
    setLoadedScope(null);
    setLoading(true);
    try {
      const [svc, tpl, calendarTargets] = await Promise.all([
        api<{ items: PerformerService[] }>(`/services?organization_id=${encodeURIComponent(orgId)}`),
        api<{ items: ServiceTemplate[] }>("/service-templates").catch(() => ({ items: [] })),
        api<{ items: PerformerCalendarTarget[] }>(
          `/organizations/${encodeURIComponent(orgId)}/calendar-targets`,
        ).catch(() => ({ items: [] })),
      ]);
      if (!current()) return;
      if (!Array.isArray(svc.items)) throw new Error("Не удалось загрузить услуги");
      setServices(svc.items);
      setLoadedScope(scope);
      setTemplates(tpl.items);
      setTargets(calendarTargets.items.filter((item) => item.resource_type === "artist"));
      setError("");
    } catch (err) {
      if (!current()) return;
      setError(err instanceof Error ? err.message : "Не удалось загрузить услуги");
      setServices([]);
    } finally {
      if (current()) setLoading(false);
    }
  }, [orgId, role, currentScope]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const invalidate = () => {
      if (loadedScope && !currentScope(loadedScope)) {
        generation.current++;
        setLoadedScope(null);
      }
    };
    window.addEventListener("storage", invalidate);
    return () => window.removeEventListener("storage", invalidate);
  }, [loadedScope, currentScope]);

  async function createService(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!orgId || !isWriteRole(role)) return;
    const form = e.currentTarget;
    const data = new FormData(form);
    const title = String(data.get("title") || "").trim();
    if (!title) {
      setError("Укажите название");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const category = String(data.get("category") || "dj");
      const body: Record<string, unknown> = {
        organization_id: orgId,
        category_code: category,
        title,
        description: String(data.get("description") || "").trim(),
        published: data.get("published") === "on",
      };
      const honorarium = String(data.get("honorarium") || "").trim();
      if (honorarium) body.honorarium_rub = Number(honorarium);
      const resourceId = String(data.get("resource_id") || "").trim();
      if (resourceId) {
        body.resource_type = "artist";
        body.resource_id = resourceId;
      }
      const created = await api<PerformerService>("/services", {
        method: "POST",
        body: JSON.stringify(body),
      });
      if (data.get("sync_tariff") === "on" && created.resource_id && created.honorarium_rub) {
        await api(`/services/${encodeURIComponent(created.id)}/sync-tariff`, { method: "POST" });
      }
      setServices((prev) => [...prev, created]);
      trackClientEvent("cabinet.service_created", { category });
      form.reset();
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось создать услугу");
    } finally {
      setBusy(false);
    }
  }

  async function createFromTemplate(templateId: string) {
    if (!orgId || !isWriteRole(role)) return;
    setTemplateBusy(templateId);
    setError("");
    try {
      const created = await api<PerformerService>("/services/from-template", {
        method: "POST",
        body: JSON.stringify({ organization_id: orgId, template_id: templateId }),
      });
      setServices((prev) => [...prev, created]);
      trackClientEvent("cabinet.service_created", { from_template: templateId });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось создать из шаблона");
    } finally {
      setTemplateBusy(null);
    }
  }

  async function patchService(id: string, patch: Partial<PerformerService>) {
    if (!orgId || !isWriteRole(role)) return false;
    setBusy(true);
    setError("");
    try {
      const updated = await api<PerformerService>(`/services/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      setServices((prev) => prev.map((item) => (item.id === id ? updated : item)));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось обновить услугу");
      return false;
    } finally {
      setBusy(false);
    }
  }

  function canEditDraft(row: PerformerService) {
    return Boolean(loadedScope && loadedScope.token && currentScope(loadedScope) &&
      isWriteRole(role) && row.organization_id === orgId && row.published === false &&
      ((row.resource_type === "artist" && Boolean(row.resource_id)) ||
       (row.resource_type == null && row.resource_id == null)));
  }

  async function saveDraft(row: PerformerService, patch: ServiceDraftPatch, checkOnly = false): Promise<ServiceDraftResult> {
    const scope = loadedScope;
    if (scope && !currentScope(scope)) {
      generation.current++;
      setLoadedScope(null);
      return { state: "conflict", message: "Контекст черновика изменился." };
    }
    const revision = generation.current;
    const ownRow = services.find(item => item.id === row.id);
    const changed = Object.keys(patch).length > 0;
    if (!scope || !canEditDraft(row) || !ownRow || !canEditDraft(ownRow) ||
        !sameBinding(row, ownRow) || !changed || draftLock.current || busy || templateBusy) {
      return { state: "conflict", message: "Контекст черновика изменился. Откройте его заново." };
    }
    if (!checkOnly && Object.keys(patch).some(key => ownRow[key as keyof ServiceDraftPatch] !== row[key as keyof ServiceDraftPatch])) {
      return { state: "conflict", message: "Черновик изменился. Откройте его заново." };
    }
    const current = () => currentScope(scope) && generation.current === revision;
    const ownsDraft = (item: PerformerService) => item?.id === row.id &&
      item.organization_id === scope.orgId && item.published === false && sameBinding(row, item);
    const accept = (item: PerformerService) => setServices(prev => prev.map(old => old.id === row.id ? item : old));
    draftLock.current = true;
    setBusy(true);
    try {
      if (!checkOnly) {
        try {
          const updated = await api<PerformerService>(`/services/${encodeURIComponent(row.id)}?draft_only=true`, {
            method: "PATCH", body: JSON.stringify(patch),
          });
          if (!current()) return { state: "conflict", message: "Организация изменилась." };
          if (ownsDraft(updated) && matchesPatch(updated, patch)) {
            accept(updated);
            return { state: "saved" };
          }
        } catch (err) {
          if (!current()) return { state: "conflict", message: "Организация изменилась." };
          if (err instanceof ApiError && [400, 401, 403, 422].includes(err.status)) {
            return { state: "retry", message: err.message };
          }
          // 5xx, network errors, conflicts and unexpected acknowledgements may
          // conceal a successful update. Re-read before permitting another PATCH.
        }
      }
      try {
        const response = await api<{ items: PerformerService[] }>(`/services?organization_id=${encodeURIComponent(scope.orgId)}`);
        if (!current()) return { state: "conflict", message: "Организация изменилась." };
        if (!Array.isArray(response.items)) throw new Error("Некорректный список");
        const updated = response.items.find(item => item.id === row.id);
        if (!updated || !ownsDraft(updated)) {
          setServices(response.items);
          return { state: "conflict", message: "Услуга больше не является этим черновиком." };
        }
        accept(updated);
        if (matchesPatch(updated, patch)) return { state: "saved" };
        if (Object.keys(patch).some(key => updated[key as keyof ServiceDraftPatch] !== row[key as keyof ServiceDraftPatch])) {
          return { state: "conflict", message: "Черновик изменился. Откройте его заново, чтобы не потерять другие изменения." };
        }
        return { state: "retry", message: "Изменения не сохранены. Можно повторить сохранение." };
      } catch {
        return { state: "check", message: "Не удалось проверить сохранение. Сначала повторите проверку." };
      }
    } finally {
      draftLock.current = false;
      setBusy(false);
    }
  }

  async function deleteService(id: string) {
    if (!orgId || !isWriteRole(role)) return;
    setBusy(true);
    setError("");
    try {
      await api(`/services/${encodeURIComponent(id)}`, { method: "DELETE" });
      setServices((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось удалить услугу");
    } finally {
      setBusy(false);
    }
  }

  async function bindService(id: string, resourceId: string) {
    if (!orgId || !isWriteRole(role) || !resourceId) return false;
    setBusy(true);
    setError("");
    try {
      const updated = await api<PerformerService>(`/services/${encodeURIComponent(id)}/profile`, {
        method: "PUT",
        body: JSON.stringify({ resource_type: "artist", resource_id: resourceId }),
      });
      setServices((prev) => prev.map((item) => (item.id === id ? updated : item)));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось привязать профиль");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function syncTariff(id: string) {
    if (!orgId || !isWriteRole(role)) return false;
    setBusy(true);
    setError("");
    try {
      await api(`/services/${encodeURIComponent(id)}/sync-tariff`, { method: "POST" });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось создать тариф каталога");
      return false;
    } finally {
      setBusy(false);
    }
  }

  return {
    services,
    templates,
    targets,
    loading,
    busy,
    templateBusy,
    error,
    canManage: isWriteRole(role),
    reload,
    createService,
    createFromTemplate,
    patchService,
    canEditDraft,
    saveDraft,
    deleteService,
    bindService,
    syncTariff,
  };
}
