import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Heart,
  RotateCcw,
  Shield,
  Sparkles,
} from 'lucide-react';
import { ANATOMICAL_CATALOG } from '@/anatomy/catalog';
import type {
  AnatomicalSystemId,
  CameraPresetId,
  DiagnosticSliceMode,
  DiagnosticState,
  LayerVisibilityState,
} from '@/anatomy/types';
import { AnatomyViewport } from '@/components/anatomy/AnatomyViewport';
import { ControlDock } from '@/components/anatomy/ControlDock';
import { InspectionDrawer } from '@/components/anatomy/InspectionDrawer';
import { useMissionStore } from '@/stores/useMissionStore';
import {
  api,
  type BodyZoneCatalog,
  type KnowledgeSource,
  type SimEnvironmentRequest,
  type SimEnvironmentResponse,
} from '@/services/api';
import {
  buildIndicatorMap,
  dataClassLabel,
  dataClassVariant,
} from '@/services/dashboardValues';
import { StatusPill } from '@/components/ui/StatusPill';

const DEFAULT_LAYERS: LayerVisibilityState = {
  skeletal: true,
  organs: true,
  muscular: true,
  cardiovascular: true,
  nervous: true,
  skin: true,
};

const DEFAULT_DIAGNOSTICS: DiagnosticState = {
  anomaliesEnabled: false,
  activeAnomalies: {
    liver_metabolic: false,
    left_knee_joint: false,
    right_forearm_strain: false,
  },
  sliceEnabled: false,
  sliceMode: 'axial',
  slicePos: 1.19,
};

const ENVIRONMENT_INPUTS: Array<{
  key: keyof Omit<SimEnvironmentRequest, 'preset'>;
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
}> = [
  { key: 'radiation_dose', label: 'Radiation', min: 0, max: 10, step: 0.05, unit: 'mSv/day' },
  { key: 'co2_cabin', label: 'Cabin CO₂', min: 0, max: 5000, step: 10, unit: 'ppm' },
  { key: 'isolation_days', label: 'Isolation', min: 0, max: 365, step: 1, unit: 'days' },
  { key: 'gravity_level', label: 'Gravity', min: 0, max: 1, step: 0.01, unit: 'g' },
  { key: 'exercise_minutes', label: 'Exercise', min: 0, max: 180, step: 5, unit: 'min/day' },
];

interface AnatomyViewProps {
  initialSystem?: AnatomicalSystemId | null;
  initialPartId?: string | null;
}

export const AnatomyView: React.FC<AnatomyViewProps> = ({
  initialSystem,
  initialPartId,
}) => {
  const {
    dashboard,
    dashboardStatus,
    setActiveNav,
    selectedMetricId,
  } = useMissionStore();

  // Read real heart rate from IRCO API indicators
  const indicatorMap = useMemo(
    () => buildIndicatorMap(dashboard?.indicators),
    [dashboard?.indicators],
  );
  const rawHeartRate = indicatorMap.get('heart_rate')?.value;
  const heartRateIndicator = indicatorMap.get('heart_rate');
  const realHeartRateBpm =
    typeof rawHeartRate === 'number' && !isNaN(rawHeartRate) && rawHeartRate > 0
      ? Math.round(rawHeartRate)
      : null;

  // Real vigilance and alerts
  const globalLevel = dashboard?.global?.level ?? 'no_data';
  const subjectId = dashboard?.subject_id ?? 'A-01';
  const isSyntheticDemo =
    dashboard?.mode === 'demo' && dashboard.data_class === 'synthetic';

  // State
  const [layers, setLayers] = useState<LayerVisibilityState>(() => {
    if (initialSystem) {
      return {
        skeletal: initialSystem === 'skeletal',
        organs: initialSystem === 'organs',
        muscular: initialSystem === 'muscular',
        cardiovascular: initialSystem === 'cardiovascular',
        nervous: initialSystem === 'nervous',
        skin: initialSystem === 'skin',
      };
    }
    return DEFAULT_LAYERS;
  });

  const [diagnostics, setDiagnostics] = useState<DiagnosticState>(DEFAULT_DIAGNOSTICS);
  const [heartRateBpm, setHeartRateBpm] = useState<number>(realHeartRateBpm ?? 0);
  const [flowSpeed, setFlowSpeed] = useState<number>(0);
  const [cameraPreset, setCameraPreset] = useState<CameraPresetId>(() => {
    if (initialSystem === 'cardiovascular' || selectedMetricId === 'heart-rate') {
      return 'thoracic';
    }
    return 'anterior';
  });
  const [presetTrigger, setPresetTrigger] = useState<number>(0);
  const [selectedPartId, setSelectedPartId] = useState<string | null>(initialPartId ?? null);
  const [hoveredPartId, setHoveredPartId] = useState<string | null>(null);
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(false);
  const [simulation, setSimulation] = useState<SimEnvironmentResponse | null>(null);
  const [simulationPreset, setSimulationPreset] = useState('');
  const [simulationOverrides, setSimulationOverrides] =
    useState<SimEnvironmentRequest | null>(null);
  const [simulationStatus, setSimulationStatus] = useState<
    'idle' | 'loading' | 'ready' | 'error'
  >('idle');
  const [simulationError, setSimulationError] = useState<string | null>(null);
  const [bodyZoneCatalog, setBodyZoneCatalog] = useState<BodyZoneCatalog | null>(null);
  const [catalogStatus, setCatalogStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [sourcesById, setSourcesById] = useState<Record<string, KnowledgeSource>>({});
  const [sourcesStatus, setSourcesStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  const baseSimulationInputs = useMemo<SimEnvironmentRequest | null>(() => {
    if (!isSyntheticDemo || dashboard?.data_class !== 'synthetic') return null;
    const radiation = indicatorMap.get('radiation_dose_daily')?.value;
    const co2 = indicatorMap.get('co2_cabin')?.value;
    const exercise = indicatorMap.get('exercise_duration')?.value;
    if (
      typeof radiation !== 'number' ||
      typeof co2 !== 'number' ||
      typeof exercise !== 'number'
    ) {
      return null;
    }
    return {
      radiation_dose: radiation,
      co2_cabin: co2,
      isolation_days: dashboard.mission?.mission_day ?? 1,
      exercise_minutes: exercise,
    };
  }, [dashboard?.data_class, dashboard?.mission?.mission_day, indicatorMap, isSyntheticDemo]);

  const simulationRequest = useMemo<SimEnvironmentRequest | null>(() => {
    if (!isSyntheticDemo) return null;
    if (simulationPreset) return { preset: simulationPreset };
    return simulationOverrides ?? baseSimulationInputs;
  }, [baseSimulationInputs, isSyntheticDemo, simulationOverrides, simulationPreset]);

  const simulationZoneLevels = useMemo(
    () =>
      Object.fromEntries(
        (simulation?.body ?? []).map((zone) => [zone.zone_id, zone.level]),
      ),
    [simulation],
  );

  useEffect(() => {
    if (!isSyntheticDemo) {
      setBodyZoneCatalog(null);
      setCatalogStatus('loading');
      setSourcesById({});
      setSourcesStatus('loading');
      return;
    }
    let active = true;
    setCatalogStatus('loading');
    setSourcesStatus('loading');
    void api.bodyZones().then(
      (catalog) => {
        if (!active) return;
        setBodyZoneCatalog(catalog);
        setCatalogStatus('ready');
      },
      () => {
        if (!active) return;
        setCatalogStatus('error');
      },
    );
    void api.knowledgeSources().then(
      (result) => {
        if (!active) return;
        setSourcesById(Object.fromEntries(result.sources.map((source) => [source.id, source])));
        setSourcesStatus('ready');
      },
      () => {
        if (!active) return;
        setSourcesStatus('error');
      },
    );
    return () => {
      active = false;
    };
  }, [isSyntheticDemo]);

  useEffect(() => {
    if (!isSyntheticDemo) {
      setSimulation(null);
      setSimulationStatus('idle');
      setSimulationError(null);
      return;
    }
    if (!simulationRequest) {
      if (dashboardStatus === 'ok') {
        setSimulation(null);
        setSimulationStatus('error');
        setSimulationError('Synthetic environment inputs are unavailable in this dashboard snapshot.');
      } else {
        setSimulationStatus('loading');
      }
      return;
    }
    let active = true;
    setSimulationStatus('loading');
    setSimulationError(null);
    void api.simulateEnvironment(simulationRequest).then(
      (result) => {
        if (!active) return;
        setSimulation(result);
        setSimulationStatus('ready');
      },
      () => {
        if (!active) return;
        setSimulation(null);
        setSimulationStatus('error');
        setSimulationError('Environment simulation is unavailable. No zone effects are shown.');
      },
    );
    return () => {
      active = false;
    };
  }, [dashboardStatus, isSyntheticDemo, simulationRequest]);

  const handleSimulationInput = (
    key: keyof Omit<SimEnvironmentRequest, 'preset'>,
    value: number,
  ) => {
    const current = simulation?.environment ?? {
      radiation_dose: 0.35,
      co2_cabin: 420,
      isolation_days: dashboard?.mission?.mission_day ?? 1,
      gravity_level: 1,
      exercise_minutes: 60,
    };
    setSimulationPreset('');
    setSimulationOverrides((previous) => ({
      ...current,
      ...previous,
      [key]: value,
    }));
  };

  // Sync with real backend telemetry when it changes
  useEffect(() => {
    setHeartRateBpm(realHeartRateBpm ?? 0);
  }, [realHeartRateBpm]);

  // If initial props change
  useEffect(() => {
    if (initialSystem) {
      setLayers({
        skeletal: initialSystem === 'skeletal',
        organs: initialSystem === 'organs',
        muscular: initialSystem === 'muscular',
        cardiovascular: initialSystem === 'cardiovascular',
        nervous: initialSystem === 'nervous',
        skin: initialSystem === 'skin',
      });
      if (initialSystem === 'cardiovascular') {
        setCameraPreset('thoracic');
        setPresetTrigger((n) => n + 1);
        setSelectedPartId('heart');
      }
    }
  }, [initialSystem]);

  // Keyboard shortcut 'H' to toggle dock
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (e.key === 'h' || e.key === 'H') {
        setDockCollapsed((prev) => !prev);
      } else if (e.key === 'Escape') {
        setSelectedPartId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleToggleLayer = useCallback((id: AnatomicalSystemId) => {
    setLayers((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const handleIsolateLayer = useCallback((id: AnatomicalSystemId) => {
    setLayers({
      skeletal: id === 'skeletal',
      organs: id === 'organs',
      muscular: id === 'muscular',
      cardiovascular: id === 'cardiovascular',
      nervous: id === 'nervous',
      skin: id === 'skin',
    });
  }, []);

  const handleResetAllLayers = useCallback(() => {
    setLayers(DEFAULT_LAYERS);
  }, []);

  const handleSelectPreset = useCallback((preset: CameraPresetId) => {
    setCameraPreset(preset);
    setPresetTrigger((n) => n + 1);
  }, []);

  const handleToggleSlice = useCallback(() => {
    setDiagnostics((prev) => ({ ...prev, sliceEnabled: !prev.sliceEnabled }));
  }, []);

  const handleChangeSliceMode = useCallback((mode: DiagnosticSliceMode) => {
    setDiagnostics((prev) => ({
      ...prev,
      sliceMode: mode,
      slicePos: mode === 'axial' ? 1.19 : 0.04,
    }));
  }, []);

  const handleChangeSlicePos = useCallback((pos: number) => {
    setDiagnostics((prev) => ({ ...prev, slicePos: pos }));
  }, []);

  const hoveredInfo = hoveredPartId ? ANATOMICAL_CATALOG[hoveredPartId] : null;
  const selectedSimulationZone = simulation?.body.find(
    (zone) => zone.zone_id === selectedPartId,
  );
  const environmentValues = simulation?.environment ?? {
    radiation_dose: baseSimulationInputs?.radiation_dose ?? 0.35,
    co2_cabin: baseSimulationInputs?.co2_cabin ?? 420,
    isolation_days: baseSimulationInputs?.isolation_days ?? 1,
    gravity_level: 1,
    exercise_minutes: baseSimulationInputs?.exercise_minutes ?? 60,
  };

  const vigilanceColor =
    globalLevel === 'red'
      ? '#ef4444'
      : globalLevel === 'amber'
      ? '#f59e0b'
      : globalLevel === 'green'
        ? '#22c55e'
        : '#94a3b8';

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#070e1c] select-none" data-testid="anatomy-view">
      {/* 1. Full-Viewport 3D Medical X-Ray Scene */}
      <AnatomyViewport
        layers={layers}
        zoneLevels={simulationZoneLevels}
        heartRateBpm={heartRateBpm}
        flowSpeed={flowSpeed}
        cameraPreset={cameraPreset}
        presetTrigger={presetTrigger}
        selectedPartId={selectedPartId}
        diagnostics={diagnostics}
        hideChrome={dockCollapsed}
        onSelectPart={setSelectedPartId}
        onHoverPart={setHoveredPartId}
        onResetAnterior={() => handleSelectPreset('anterior')}
      />

      {/* 2. Top-Left SpaceMed Command Bar */}
      <div
        className={`pointer-events-auto absolute left-6 top-5 z-20 flex flex-col gap-2 transition-opacity duration-300 ${
          dockCollapsed ? 'opacity-0 pointer-events-none' : 'opacity-100'
        }`}
      >
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setActiveNav('mission-overview')}
            className="flex items-center gap-1.5 rounded-lg border border-[#00CFFF]/30 bg-[#081A30]/85 px-3 py-1.5 text-xs font-mono text-[#00CFFF] hover:bg-[#00CFFF]/20 hover:text-white transition-colors cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Cockpit</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveNav('crew-health')}
            className="flex items-center gap-1.5 rounded-lg border border-[#00CFFF]/30 bg-[#081A30]/85 px-3 py-1.5 text-xs font-mono text-[#00CFFF] hover:bg-[#00CFFF]/20 hover:text-white transition-colors cursor-pointer"
          >
            <Activity className="h-3.5 w-3.5" />
            <span>Santé Équipage</span>
          </button>
        </div>

        {/* Title and Telemetry Context */}
        <div className="rounded-xl border border-sky-400/20 bg-[#081A30]/85 p-3 backdrop-blur-md shadow-xl min-w-[280px]">
          <div className="flex items-center justify-between gap-3">
            <h1 className="text-xs font-heading font-bold uppercase tracking-wider text-white">
              Mannequin Anatomique 3D
            </h1>
            <span
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-mono font-bold"
              style={{
                backgroundColor: `${vigilanceColor}20`,
                color: vigilanceColor,
                border: `1px solid ${vigilanceColor}50`,
              }}
            >
              <Shield className="h-2.5 w-2.5" />
              {globalLevel.toUpperCase()}
            </span>
          </div>

          <div className="mt-1 flex items-center gap-2 text-[11px] font-mono text-slate-300">
            <span>Sujet : {subjectId}</span>
            <span>·</span>
            <span className="flex items-center gap-1 font-bold">
              <Heart className="h-3 w-3" />
              {realHeartRateBpm === null
                ? '— BPM · Aucune donnée'
                : `${realHeartRateBpm} BPM`}
              <StatusPill
                label={dataClassLabel(realHeartRateBpm === null ? null : heartRateIndicator?.data_class)}
                variant={dataClassVariant(realHeartRateBpm === null ? null : heartRateIndicator?.data_class)}
                showDot={false}
              />
            </span>
          </div>

          <p className="mt-1.5 text-[10px] text-slate-400">
            Schéma illustratif; seule la fréquence cardiaque est reliée à la télémétrie.
          </p>
          <p className="mt-1 text-[11px] text-slate-400">
            {hoveredInfo
              ? `${hoveredInfo.name} · ${hoveredInfo.region}`
              : 'Cliquez sur une structure 3D pour l’inspecter · Rotation libre à la souris'}
          </p>

          {realHeartRateBpm !== null && heartRateBpm !== realHeartRateBpm && (
            <button
              type="button"
              onClick={() => setHeartRateBpm(realHeartRateBpm)}
              className="mt-2 flex items-center gap-1 text-[10px] font-mono text-cyan-400 hover:underline cursor-pointer"
            >
              <RotateCcw className="h-2.5 w-2.5" />
              <span>Réinitialiser la visualisation sur la mesure API ({realHeartRateBpm} BPM)</span>
            </button>
          )}
        </div>
      </div>

      {isSyntheticDemo && (
        <section
          aria-label="Environmental simulation controls"
          data-testid="simulation-controls"
          className="pointer-events-auto absolute right-6 top-5 z-20 w-[min(320px,calc(100vw-3rem))] rounded-xl border border-amber-400/25 bg-[#081A30]/95 p-3 text-slate-100 shadow-xl backdrop-blur-md"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-amber-200">
              SIMULATED ENVIRONMENT
            </h2>
            <StatusPill label="SIMULATED" variant="synthetic" showDot={false} />
          </div>
          <label className="mt-2 block text-[10px] font-mono text-slate-300">
            Preset
            <select
              aria-label="Environment simulation preset"
              data-testid="simulation-preset"
              value={simulationPreset}
              onChange={(event) => {
                setSimulationPreset(event.target.value);
                setSimulationOverrides(null);
              }}
              className="mt-1 w-full rounded border border-slate-600 bg-slate-950 px-2 py-1.5 text-xs text-white"
            >
              <option value="">Current synthetic mission day</option>
              <option value="nominal">Nominal</option>
              <option value="solar_particle_event">Solar particle event</option>
              <option value="high_cabin_co2">High cabin CO₂</option>
              <option value="long_isolation_day124">Long isolation · day 124</option>
              <option value="reduced_exercise">Reduced exercise</option>
            </select>
          </label>

          <div className="mt-2 space-y-1.5">
            {ENVIRONMENT_INPUTS.map((input) => (
              <label
                key={input.key}
                className="grid grid-cols-[78px_1fr_auto] items-center gap-2 text-[10px] font-mono text-slate-300"
              >
                <span>{input.label}</span>
                <input
                  type="range"
                  aria-label={input.label}
                  min={input.min}
                  max={input.max}
                  step={input.step}
                  value={environmentValues[input.key] ?? input.min}
                  disabled={simulationStatus === 'loading'}
                  onChange={(event) =>
                    handleSimulationInput(input.key, Number(event.target.value))
                  }
                  className="w-full accent-amber-400"
                />
                <span className="min-w-[58px] text-right text-slate-200">
                  {environmentValues[input.key]} {input.unit}
                </span>
              </label>
            ))}
          </div>

          <p aria-live="polite" className="mt-2 text-[10px] text-amber-100/80">
            {simulationStatus === 'loading'
              ? 'Loading simulation…'
              : simulationStatus === 'error'
                ? simulationError
                : simulation?.disclaimer ?? 'Simulation results are not physiological measurements.'}
          </p>
          {simulationStatus === 'ready' && (
            <div className="mt-2 border-t border-amber-400/15 pt-2">
              <p className="text-[9px] font-mono uppercase text-slate-400">
                Active sourced zones
              </p>
              {simulation?.body.some((zone) => zone.level > 0) ? (
                <ul className="mt-1 space-y-1">
                  {simulation.body
                    .filter((zone) => zone.level > 0)
                    .map((zone) => (
                      <li key={zone.zone_id}>
                        <button
                          type="button"
                          aria-label={`Inspect ${zone.name}`}
                          onClick={() => setSelectedPartId(zone.zone_id)}
                          className="w-full rounded bg-slate-900/80 px-2 py-1 text-left text-[10px] text-amber-100 hover:bg-slate-800"
                        >
                          {zone.name} · LEVEL {zone.level}
                        </button>
                      </li>
                    ))}
                </ul>
              ) : (
                <p data-testid="simulation-no-zone-effects" className="mt-1 text-[10px] text-slate-400">
                  No sourced body zones are above level 0.
                </p>
              )}
            </div>
          )}
          <p className="mt-1 text-[9px] text-slate-400">
            {catalogStatus === 'error'
              ? 'Body-zone catalogue unavailable.'
              : bodyZoneCatalog
                ? `Grey = no documented link · ${
                    bodyZoneCatalog.zones.filter(
                      (zone) => zone.link_status === 'no_documented_link',
                    ).length
                  } zones`
                : 'Loading body-zone catalogue…'}
          </p>
        </section>
      )}

      {/* 3. Clinical Inspection Drawer */}
      {!dockCollapsed && (
        <InspectionDrawer
          partId={selectedPartId}
          simulationZone={selectedSimulationZone}
          sourcesById={sourcesById}
          sourcesStatus={sourcesStatus}
          onClose={() => setSelectedPartId(null)}
          onIsolateSystem={handleIsolateLayer}
        />
      )}

      {/* 4. Collapsible Bottom Control Dock */}
      <ControlDock
        collapsed={dockCollapsed}
        onToggleCollapse={() => setDockCollapsed((prev) => !prev)}
        layers={layers}
        onToggleLayer={handleToggleLayer}
        onIsolateLayer={handleIsolateLayer}
        onResetAllLayers={handleResetAllLayers}
        heartRateBpm={heartRateBpm}
        hasHeartRate={realHeartRateBpm !== null}
        onChangeBpm={setHeartRateBpm}
        flowSpeed={flowSpeed}
        onChangeFlowSpeed={setFlowSpeed}
        cameraPreset={cameraPreset}
        onSelectPreset={handleSelectPreset}
        diagnostics={diagnostics}
        onToggleSlice={handleToggleSlice}
        onChangeSliceMode={handleChangeSliceMode}
        onChangeSlicePos={handleChangeSlicePos}
      />
    </div>
  );
};
