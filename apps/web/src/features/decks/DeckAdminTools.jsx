// @ts-check
import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { listAgentModels, queryKeys } from "../../api.js";

export function DeckAdminTools({ deck, onAdminTool, onLoadAgentSettings, onSaveAgentSettings }) {
  const [componentName, setComponentName] = useState('');
  const [layoutName, setLayoutName] = useState('');
  const [dependencyName, setDependencyName] = useState('');
  const [dependencyVersion, setDependencyVersion] = useState('');
  const [installDependency, setInstallDependency] = useState(false);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState('');
  const [agentBaseUrl, setAgentBaseUrl] = useState('');
  const [agentMemberModel, setAgentMemberModel] = useState('');
  const [agentAdminModel, setAgentAdminModel] = useState('');
  const [agentTimeoutMs, setAgentTimeoutMs] = useState('');
  const [sandboxOverrides, setSandboxOverrides] = useState({ enabled: 'global', network: 'global', python: 'global', javascript: 'global' });
  const [templateName, setTemplateName] = useState('');
  const [templateDescription, setTemplateDescription] = useState('');
  const providerBaseUrl = agentBaseUrl.trim();
  const modelsQuery = useQuery({
    queryKey: queryKeys.agentModels(providerBaseUrl),
    queryFn: () => listAgentModels(providerBaseUrl),
    enabled: Boolean(providerBaseUrl),
    staleTime: 60_000,
    retry: 1,
  });
  const modelOptions = useMemo(() => {
    const values = new Set([agentMemberModel, agentAdminModel, ...(modelsQuery.data ?? [])].filter(Boolean));
    return [...values].sort((left, right) => left.localeCompare(right));
  }, [agentMemberModel, agentAdminModel, modelsQuery.data]);

  React.useEffect(() => {
    let ignore = false;
    onLoadAgentSettings?.().then((agent) => {
      if (ignore || !agent) return;
      setAgentBaseUrl(agent.baseUrl ?? deck?.agent?.baseUrl ?? '');
      setAgentMemberModel(agent.memberModel ?? deck?.agent?.memberModel ?? '');
      setAgentAdminModel(agent.adminModel ?? deck?.agent?.adminModel ?? '');
      setAgentTimeoutMs(agent.timeoutMs ? String(agent.timeoutMs) : '');
      setSandboxOverrides(Object.fromEntries(['enabled', 'network', 'python', 'javascript'].map((key) => [
        key,
        agent.overrides?.sandbox?.[key]
          ? (agent.sandbox?.[key] ? 'enabled' : 'disabled')
          : 'global',
      ])));
    }).catch(() => null);
    return () => { ignore = true; };
  }, [deck?.id]);

  const run = async (action, input, success) => {
    setBusy(action);
    setStatus('');
    try {
      await onAdminTool?.(action, input);
      setStatus(success);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Admin tool failed.');
    } finally {
      setBusy('');
    }
  };

  return (
    <section className="card shadow-sm mt-3">
      <div className="card-header">
        <h3 className="h5 mb-1">Admin deck tools</h3>
        <p className="text-body-secondary small mb-0">Create deck-local Vue files, manage dependencies, and rebuild the draft preview.</p>
      </div>
      <div className="card-body">
        {status ? <section className="alert alert-info py-2" role="status">{status}</section> : null}
        <form className="d-grid gap-2 mb-3" onSubmit={async (event) => {
          event.preventDefault();
          await run('template', { name: templateName, description: templateDescription }, 'Template saved and is ready for new decks.');
          setTemplateName('');
          setTemplateDescription('');
        }}>
          <label className="form-label" htmlFor="adminTemplateName">Save as template</label>
          <input className="form-control" id="adminTemplateName" value={templateName} onChange={(event) => setTemplateName(event.target.value)} placeholder="Client pitch" required />
          <input className="form-control" value={templateDescription} onChange={(event) => setTemplateDescription(event.target.value)} placeholder="Optional description" />
          <button className="btn btn-outline-secondary" disabled={busy === 'template'} type="submit">Save as template</button>
        </form>
        <form
          className="d-grid gap-2 mb-3"
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy('agentSettings');
            setStatus('');
            try {
              await onSaveAgentSettings?.({
                baseUrl: agentBaseUrl,
                memberModel: agentMemberModel,
                adminModel: agentAdminModel,
                timeoutMs: agentTimeoutMs ? Number(agentTimeoutMs) : undefined,
                sandbox: Object.fromEntries(Object.entries(sandboxOverrides)
                  .filter(([, value]) => value !== 'global')
                  .map(([key, value]) => [key, value === 'enabled'])),
              });
              setStatus('Deck agent settings saved.');
            } catch (error) {
              setStatus(error instanceof Error ? error.message : 'Agent settings failed.');
            } finally {
              setBusy('');
            }
          }}
        >
          <label className="form-label" htmlFor="deckAgentBaseUrl">Deck agent overrides</label>
          <input className="form-control" id="deckAgentBaseUrl" value={agentBaseUrl} onChange={(event) => setAgentBaseUrl(event.target.value)} placeholder="Model provider base URL" />
          <label className="form-label mb-0" htmlFor="deckAgentMemberModel">Employee model</label>
          <select className="form-select" id="deckAgentMemberModel" value={agentMemberModel} onChange={(event) => setAgentMemberModel(event.target.value)}>
            <option value="">Use global setting</option>
            {modelOptions.map((model) => <option key={model} value={model}>{model}</option>)}
          </select>
          <label className="form-label mb-0" htmlFor="deckAgentAdminModel">Admin model</label>
          <select className="form-select" id="deckAgentAdminModel" value={agentAdminModel} onChange={(event) => setAgentAdminModel(event.target.value)}>
            <option value="">Use global setting</option>
            {modelOptions.map((model) => <option key={model} value={model}>{model}</option>)}
          </select>
          <input className="form-control" value={agentTimeoutMs} onChange={(event) => setAgentTimeoutMs(event.target.value)} inputMode="numeric" placeholder="Timeout ms" />
          <fieldset className="border rounded p-3">
            <legend className="float-none w-auto px-2 fs-6 mb-0">Sandbox overrides</legend>
            <p className="text-body-secondary small mb-2">Each value inherits the global setting unless you set a deck-specific value.</p>
            {[
              ['enabled', 'Sandboxed Bash'],
              ['network', 'Network access'],
              ['python', 'Python'],
              ['javascript', 'JavaScript'],
            ].map(([key, label]) => (
              <label className="d-flex align-items-center justify-content-between gap-2 mb-2" key={key}>
                <span>{label}</span>
                <select
                  className="form-select form-select-sm"
                  style={{ maxWidth: '12rem' }}
                  value={sandboxOverrides[key]}
                  onChange={(event) => setSandboxOverrides((current) => ({ ...current, [key]: event.target.value }))}
                  aria-label={`${label} override`}
                >
                  <option value="global">Use global setting</option>
                  <option value="enabled">Enabled</option>
                  <option value="disabled">Disabled</option>
                </select>
              </label>
            ))}
            <p className="text-body-secondary small mb-0">Network access allows the sandbox to make external requests. Python and JavaScript run inside their own virtual runtimes.</p>
          </fieldset>
          <div className="d-flex flex-wrap gap-2">
            <button className="btn btn-outline-secondary" disabled={busy === 'agentSettings'} type="submit">Save agent settings</button>
            <button className="btn btn-outline-secondary" disabled={!providerBaseUrl || modelsQuery.isFetching} type="button" onClick={() => modelsQuery.refetch()}>
              {modelsQuery.isFetching ? 'Loading models...' : 'Refresh models'}
            </button>
          </div>
          {modelsQuery.isError ? <p className="text-body-secondary small mb-0">Could not load models from this provider. Clear a model to use the global setting.</p> : null}
        </form>
        <form
          className="d-grid gap-2 mb-3"
          onSubmit={async (event) => {
            event.preventDefault();
            await run('component', { name: componentName }, 'Component created.');
            setComponentName('');
          }}
        >
          <label className="form-label" htmlFor="adminComponentName">Component</label>
          <div className="input-group">
            <input className="form-control" id="adminComponentName" value={componentName} onChange={(event) => setComponentName(event.target.value)} placeholder="MetricBadge" required />
            <button className="btn btn-outline-secondary" disabled={busy === 'component'} type="submit">Create</button>
          </div>
        </form>
        <form
          className="d-grid gap-2 mb-3"
          onSubmit={async (event) => {
            event.preventDefault();
            await run('layout', { name: layoutName }, 'Layout created.');
            setLayoutName('');
          }}
        >
          <label className="form-label" htmlFor="adminLayoutName">Layout</label>
          <div className="input-group">
            <input className="form-control" id="adminLayoutName" value={layoutName} onChange={(event) => setLayoutName(event.target.value)} placeholder="metric-grid" required />
            <button className="btn btn-outline-secondary" disabled={busy === 'layout'} type="submit">Create</button>
          </div>
        </form>
        <form
          className="d-grid gap-2 mb-3"
          onSubmit={async (event) => {
            event.preventDefault();
            await run('dependency', { name: dependencyName, version: dependencyVersion, install: installDependency }, 'Dependency saved.');
            setDependencyName('');
            setDependencyVersion('');
            setInstallDependency(false);
          }}
        >
          <label className="form-label" htmlFor="adminDependencyName">Dependency</label>
          <input className="form-control" id="adminDependencyName" value={dependencyName} onChange={(event) => setDependencyName(event.target.value)} placeholder="package-name" required />
          <input className="form-control" value={dependencyVersion} onChange={(event) => setDependencyVersion(event.target.value)} placeholder="Version or dist tag" />
          <div className="form-check">
            <input className="form-check-input" id="adminDependencyInstall" type="checkbox" checked={installDependency} onChange={(event) => setInstallDependency(event.target.checked)} />
            <label className="form-check-label" htmlFor="adminDependencyInstall">Run npm install</label>
          </div>
          <button className="btn btn-outline-secondary" disabled={busy === 'dependency'} type="submit">Add dependency</button>
        </form>
        <button className="btn btn-outline-secondary w-100" disabled={busy === 'restartPreview'} type="button" onClick={() => run('restartPreview', {}, 'Draft rebuild started. Reload the preview frame in a moment.')}>Rebuild draft preview</button>
      </div>
    </section>
  );
}
