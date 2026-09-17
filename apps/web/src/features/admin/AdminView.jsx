// @ts-check
import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getAdminSettings, listAgentModels, listUsers, queryKeys, updateAdminSettings, updateUser } from "../../api.js";

import { Icon } from '../../components/Icon.jsx';
import { TemplateLayoutGallery } from '../../components/TemplateLayoutGallery.jsx';

export function TemplatesView({ scaffolds, loading }) {
  return (
    <section>
      <p className="page-eyebrow mb-1">Workspace</p>
      <h2 className="h3 mb-1">Templates</h2>
      <p className="text-body-secondary mb-4" style={{ maxWidth: '44rem' }}>Every deck starts from a template. Review the sample layouts below to see the visual language and available starting structures.</p>
      {loading ? <div className="card shadow-sm"><div className="card-body text-body-secondary">Loading templates...</div></div> : null}
      {!loading && !scaffolds.length ? <div className="card shadow-sm"><div className="card-body text-body-secondary">No templates are available.</div></div> : null}
      {!loading ? <div className="d-grid gap-4">
        {scaffolds.map((scaffold) => (
          <article className="card shadow-sm overflow-hidden" key={scaffold.key}>
            <div className="card-header d-flex flex-wrap align-items-start justify-content-between gap-3 p-3 p-md-4">
              <div className="d-flex align-items-start gap-3">
                <span className="hero-step-icon template-icon" aria-hidden="true"><Icon name="palette" size={20} /></span>
                <div>
                  <div className="d-flex flex-wrap align-items-center gap-2 mb-1">
                    <h3 className="h5 mb-0">{scaffold.name}</h3>
                    {scaffold.isDefault ? <span className="badge text-bg-primary">Default</span> : null}
                  </div>
                  <p className="text-body-secondary small mb-0">{scaffold.description || scaffold.key}</p>
                </div>
              </div>
              <span className="badge text-bg-light">{scaffold.layouts?.length ?? 0} layouts</span>
            </div>
            <div className="card-body p-3 p-md-4">
              <TemplateLayoutGallery layouts={scaffold.layouts} templateName={scaffold.name} />
            </div>
          </article>
        ))}
      </div> : null}
    </section>
  );
}

export function AdminView({ scaffolds, onInvite, onSettingsSaved }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState('employee');
  const [status, setStatus] = useState('');
  const usersQuery = useQuery({ queryKey: ['users'], queryFn: listUsers });
  const settingsQuery = useQuery({ queryKey: queryKeys.settings, queryFn: getAdminSettings });
  const queryClient = useQueryClient();
  const updateUserMutation = useMutation({
    mutationFn: ({ userId, patch }) => updateUser(userId, patch),
    onSuccess: () => {
      setStatus('User updated.');
      queryClient.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (error) => {
      setStatus(error instanceof Error ? error.message : 'Could not update user.');
    },
  });
  return (
    <section>
      <p className="page-eyebrow mb-1">Admin</p>
      <h2 className="h3 mb-4">Users</h2>
      {status ? <section className="alert alert-info py-2" role="status">{status}</section> : null}
      <div className="card shadow-sm">
        <div className="card-body">
          <form
            className="row g-3 align-items-end"
            onSubmit={async (event) => {
              event.preventDefault();
              await onInvite({ email, name, role });
              await queryClient.invalidateQueries({ queryKey: ['users'] });
              setEmail('');
              setName('');
              setRole('employee');
            }}
          >
            <div className="col-12 col-lg-4">
              <label className="form-label" htmlFor="inviteEmail">Email</label>
              <input className="form-control" id="inviteEmail" value={email} onChange={(event) => setEmail(event.target.value)} type="email" placeholder="teammate@company.com" required />
            </div>
            <div className="col-12 col-lg-3">
              <label className="form-label" htmlFor="inviteName">Name</label>
              <input className="form-control" id="inviteName" value={name} onChange={(event) => setName(event.target.value)} placeholder="Name" />
            </div>
            <div className="col-12 col-lg-3">
              <label className="form-label" htmlFor="inviteRole">Role</label>
              <select className="form-select" id="inviteRole" value={role} onChange={(event) => setRole(event.target.value)}>
                <option value="employee">Employee</option>
                <option value="admin">Admin</option>
              </select>
            </div>
            <div className="col-12 col-lg-2">
              <button className="btn btn-primary w-100" type="submit">Invite</button>
            </div>
          </form>
        </div>
      </div>
      <AdminSettings
        settings={settingsQuery.data}
        loading={settingsQuery.isLoading}
        onSave={async (input) => {
          await updateAdminSettings(input);
          await queryClient.invalidateQueries({ queryKey: queryKeys.settings });
          onSettingsSaved?.();
        }}
      />
      <AdminTemplates
        scaffolds={scaffolds}
        settings={settingsQuery.data}
        loading={settingsQuery.isLoading}
        onSave={async (input) => {
          await updateAdminSettings(input);
          await queryClient.invalidateQueries({ queryKey: queryKeys.settings });
          await queryClient.invalidateQueries({ queryKey: queryKeys.scaffolds });
          onSettingsSaved?.();
        }}
      />
      <div className="card shadow-sm mt-3">
        <div className="card-header"><h3 className="h5 mb-0">Existing users</h3></div>
        <ul className="list-group list-group-flush">
          {usersQuery.isLoading ? <li className="list-group-item text-body-secondary">Loading users...</li> : null}
          {usersQuery.data?.map((user) => (
            <li className="list-group-item d-flex flex-wrap align-items-center justify-content-between gap-2" key={user.id}>
              <span>
                <strong className="d-block">{user.name || user.email}</strong>
                <span className="text-body-secondary small">{user.email}</span>
              </span>
              <span className="d-flex align-items-center gap-2">
                <select
                  className="form-select form-select-sm"
                  value={user.role}
                  disabled={updateUserMutation.isPending}
                  onChange={(event) => updateUserMutation.mutate({ userId: user.id, patch: { role: event.target.value } })}
                  aria-label={`Role for ${user.email}`}
                >
                  <option value="employee">Employee</option>
                  <option value="admin">Admin</option>
                </select>
                <select
                  className="form-select form-select-sm"
                  value={user.status}
                  disabled={updateUserMutation.isPending}
                  onChange={(event) => updateUserMutation.mutate({ userId: user.id, patch: { status: event.target.value } })}
                  aria-label={`Status for ${user.email}`}
                >
                  <option value="invited">Invited</option>
                  <option value="active">Active</option>
                  <option value="disabled">Disabled</option>
                </select>
              </span>
            </li>
          ))}
          {!usersQuery.isLoading && !usersQuery.data?.length ? <li className="list-group-item text-body-secondary">No users found.</li> : null}
        </ul>
      </div>
    </section>
  );
}

export function AdminSettings({ settings, loading, onSave }) {
  const queryClient = useQueryClient();
  const [baseUrl, setBaseUrl] = useState('');
  const [memberModel, setMemberModel] = useState('');
  const [adminModel, setAdminModel] = useState('');
  const [timeoutMs, setTimeoutMs] = useState('120000');
  const [sandbox, setSandbox] = useState({ enabled: false, network: false, python: false, javascript: false });
  const [dirty, setDirty] = useState(false);
  const providerBaseUrl = baseUrl.trim();
  const modelsQuery = useQuery({
    queryKey: queryKeys.agentModels(providerBaseUrl),
    queryFn: () => listAgentModels(providerBaseUrl),
    enabled: Boolean(providerBaseUrl),
    staleTime: 60_000,
    retry: 1,
  });
  const modelOptions = useMemo(() => {
    const values = new Set([memberModel, adminModel, ...(modelsQuery.data ?? [])].filter(Boolean));
    return [...values].sort((left, right) => left.localeCompare(right));
  }, [memberModel, adminModel, modelsQuery.data]);

  React.useEffect(() => {
    if (!settings || dirty) return;
    setBaseUrl(settings.agent?.baseUrl ?? '');
    setMemberModel(settings.agent?.memberModel ?? '');
    setAdminModel(settings.agent?.adminModel ?? '');
    setTimeoutMs(String(settings.agent?.timeoutMs ?? 120000));
    setSandbox({
      enabled: Boolean(settings.agent?.sandbox?.enabled),
      network: Boolean(settings.agent?.sandbox?.network),
      python: Boolean(settings.agent?.sandbox?.python),
      javascript: Boolean(settings.agent?.sandbox?.javascript),
    });
  }, [settings, dirty]);

  return (
    <div className="card shadow-sm mt-3">
      <div className="card-header">
        <h3 className="h5 mb-1">Agent settings</h3>
        <p className="text-body-secondary small mb-0">Configure pi-agent-core and its OpenAI-compatible tool-calling model provider.</p>
      </div>
      <div className="card-body">
        {loading ? <p className="text-body-secondary">Loading settings...</p> : null}
        <form
          className="row g-3 align-items-end"
          onSubmit={async (event) => {
            event.preventDefault();
            await onSave?.({
              agent: {
                baseUrl,
                memberModel,
                adminModel,
                timeoutMs: Number(timeoutMs),
                sandbox,
              },
            });
            setDirty(false);
          }}
        >
          <div className="col-12 col-lg-5">
            <label className="form-label" htmlFor="agentBaseUrl">Model provider base URL</label>
            <input className="form-control" id="agentBaseUrl" value={baseUrl} onChange={(event) => { setBaseUrl(event.target.value); setDirty(true); }} placeholder="http://127.0.0.1:3033/v1" />
          </div>
          <div className="col-12 col-lg-2">
            <label className="form-label" htmlFor="memberModel">Employee model</label>
            <select className="form-select" id="memberModel" value={memberModel} onChange={(event) => { setMemberModel(event.target.value); setDirty(true); }}>
              <option value="">Select model</option>
              {modelOptions.map((model) => <option key={model} value={model}>{model}</option>)}
            </select>
          </div>
          <div className="col-12 col-lg-2">
            <label className="form-label" htmlFor="adminModel">Admin model</label>
            <select className="form-select" id="adminModel" value={adminModel} onChange={(event) => { setAdminModel(event.target.value); setDirty(true); }}>
              <option value="">Select model</option>
              {modelOptions.map((model) => <option key={model} value={model}>{model}</option>)}
            </select>
          </div>
          <div className="col-12 col-lg-3">
            <label className="form-label" htmlFor="agentTimeout">Timeout ms</label>
            <input className="form-control" id="agentTimeout" value={timeoutMs} onChange={(event) => { setTimeoutMs(event.target.value); setDirty(true); }} inputMode="numeric" />
          </div>
          <div className="col-12">
            <fieldset className="border rounded p-3">
              <legend className="float-none w-auto px-2 fs-6 mb-0">Agent sandbox</legend>
              <p className="text-body-secondary small mb-2">These are the global defaults. Decks can override each value in Admin deck tools.</p>
              <div className="row g-2">
                {[
                  ['enabled', 'Enable sandboxed Bash'],
                  ['network', 'Allow network access'],
                  ['python', 'Allow Python'],
                  ['javascript', 'Allow JavaScript'],
                ].map(([key, label]) => (
                  <div className="col-12 col-md-6" key={key}>
                    <label className="form-check">
                      <input
                        className="form-check-input"
                        type="checkbox"
                        checked={sandbox[key]}
                        onChange={(event) => { setSandbox((current) => ({ ...current, [key]: event.target.checked })); setDirty(true); }}
                      />
                      <span className="form-check-label">{label}</span>
                    </label>
                  </div>
                ))}
              </div>
              <p className="text-body-secondary small mb-0 mt-2">Network access allows external requests from the virtual runtime. Python and JavaScript remain inside their sandboxed runtimes.</p>
            </fieldset>
          </div>
          <div className="col-12 col-lg-3">
            <button className="btn btn-primary w-100" type="submit">Save settings</button>
          </div>
          <div className="col-12 col-lg-3">
            <button
              className="btn btn-outline-secondary w-100"
              type="button"
              disabled={!providerBaseUrl || modelsQuery.isFetching}
              onClick={() => queryClient.invalidateQueries({ queryKey: queryKeys.agentModels(providerBaseUrl) })}
            >
              {modelsQuery.isFetching ? 'Loading models...' : 'Refresh models'}
            </button>
          </div>
          <div className="col-12 col-lg-3">
            <span className="text-body-secondary small">
              SMTP {settings?.smtp?.enabled ? 'configured' : 'not configured'} · Database {settings?.database?.enabled ? 'enabled' : 'not enabled'}
            </span>
          </div>
          <div className="col-12">
            {modelsQuery.isError ? <section className="alert alert-warning py-2 mb-0" role="alert">{modelsQuery.error instanceof Error ? modelsQuery.error.message : 'Could not load model provider models.'}</section> : null}
            {!modelsQuery.isError && providerBaseUrl ? <span className="text-body-secondary small">Pi agent-core will use models loaded from {providerBaseUrl.replace(/\/$/, '')}/models.</span> : null}
          </div>
        </form>
      </div>
    </div>
  );
}

export function AdminTemplates({ scaffolds, settings, loading, onSave }) {
  const [defaultKey, setDefaultKey] = useState('');
  const [items, setItems] = useState({});
  const [dirty, setDirty] = useState(false);
  const templateSettings = settings?.scaffolds ?? {};

  React.useEffect(() => {
    if (dirty || !scaffolds?.length) return;
    setDefaultKey(templateSettings.defaultKey ?? scaffolds.find((item) => item.isDefault)?.key ?? scaffolds[0]?.key ?? '');
    setItems(Object.fromEntries(scaffolds.map((scaffold) => {
      const persisted = templateSettings.items?.[scaffold.key] ?? {};
      return [scaffold.key, {
        name: persisted.name ?? scaffold.name ?? '',
        description: persisted.description ?? scaffold.description ?? '',
        isActive: persisted.isActive ?? scaffold.isActive ?? true,
        minRole: persisted.minRole ?? scaffold.minRole ?? 'employee',
      }];
    })));
  }, [scaffolds, templateSettings, dirty]);

  const updateItem = (key, patch) => {
    setItems((current) => ({
      ...current,
      [key]: {
        ...(current[key] ?? {}),
        ...patch,
      },
    }));
    setDirty(true);
  };

  return (
    <div className="card shadow-sm mt-3">
      <div className="card-header">
        <h3 className="h5 mb-1">Templates</h3>
        <p className="text-body-secondary small mb-0">Curate scaffold folders that employees can use when creating decks.</p>
      </div>
      <div className="card-body">
        {loading ? <p className="text-body-secondary">Loading templates...</p> : null}
        {!loading && !scaffolds.length ? <p className="text-body-secondary mb-0">No scaffold folders found.</p> : null}
        {scaffolds.length ? (
          <form
            className="d-grid gap-3"
            onSubmit={async (event) => {
              event.preventDefault();
              await onSave?.({
                scaffolds: {
                  defaultKey,
                  items,
                },
              });
              setDirty(false);
            }}
          >
            <div className="row g-3 align-items-end">
              <div className="col-12 col-lg-6">
                <label className="form-label" htmlFor="defaultScaffold">Default template</label>
                <select className="form-select" id="defaultScaffold" value={defaultKey} onChange={(event) => { setDefaultKey(event.target.value); setDirty(true); }}>
                  {scaffolds.map((scaffold) => <option key={scaffold.key} value={scaffold.key}>{items[scaffold.key]?.name || scaffold.name}</option>)}
                </select>
              </div>
              <div className="col-12 col-lg-3">
                <button className="btn btn-primary w-100" type="submit">Save templates</button>
              </div>
            </div>
            <div className="list-group">
              {scaffolds.map((scaffold) => {
                const item = items[scaffold.key] ?? {};
                return (
                  <section className="list-group-item" key={scaffold.key}>
                    <div className="row g-3 align-items-end">
                      <div className="col-12 col-lg-3">
                        <label className="form-label" htmlFor={`templateName-${scaffold.key}`}>Name</label>
                        <input className="form-control" id={`templateName-${scaffold.key}`} value={item.name ?? ''} onChange={(event) => updateItem(scaffold.key, { name: event.target.value })} />
                      </div>
                      <div className="col-12 col-lg-4">
                        <label className="form-label" htmlFor={`templateDescription-${scaffold.key}`}>Description</label>
                        <input className="form-control" id={`templateDescription-${scaffold.key}`} value={item.description ?? ''} onChange={(event) => updateItem(scaffold.key, { description: event.target.value })} />
                      </div>
                      <div className="col-6 col-lg-2">
                        <label className="form-label" htmlFor={`templateRole-${scaffold.key}`}>Minimum role</label>
                        <select className="form-select" id={`templateRole-${scaffold.key}`} value={item.minRole ?? 'employee'} onChange={(event) => updateItem(scaffold.key, { minRole: event.target.value })}>
                          <option value="employee">Employee</option>
                          <option value="admin">Admin</option>
                        </select>
                      </div>
                      <div className="col-6 col-lg-2">
                        <div className="form-check form-switch">
                          <input className="form-check-input" id={`templateActive-${scaffold.key}`} type="checkbox" checked={item.isActive ?? true} onChange={(event) => updateItem(scaffold.key, { isActive: event.target.checked })} />
                          <label className="form-check-label" htmlFor={`templateActive-${scaffold.key}`}>Active</label>
                        </div>
                      </div>
                      <div className="col-12 col-lg-1">
                        <span className="badge text-bg-light">{scaffold.key}</span>
                      </div>
                    </div>
                  </section>
                );
              })}
            </div>
          </form>
        ) : null}
      </div>
    </div>
  );
}
