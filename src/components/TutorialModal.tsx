import React, { useState, useEffect } from 'react';
import {
  X,
  ChevronRight,
  ChevronLeft,
  Smartphone,
  Hash,
  ShieldCheck,
  CheckCircle2,
  Lock,
  ArrowRight,
  ExternalLink,
  Sparkles,
} from 'lucide-react';

import { SwipeDeck } from './gestures/SwipeDeck';

interface TutorialModalProps {
  isOpen: boolean;
  onClose: () => void;
  onStartPairing?: () => void;
}

export const TutorialModal: React.FC<TutorialModalProps> = ({
  isOpen,
  onClose,
  onStartPairing,
}) => {
  const [currentStep, setCurrentStep] = useState(0);

  // Keyboard navigation
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight' && currentStep < 3) setCurrentStep((s) => s + 1);
      if (e.key === 'ArrowLeft' && currentStep > 0) setCurrentStep((s) => s - 1);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, currentStep, onClose]);

  if (!isOpen) return null;

  const steps = [
    {
      stepNumber: '01',
      title: 'Introduce tu número con código de país',
      subtitle: 'Configuración inicial del puente',
      content: (
        <div className="space-y-4">
          <p className="text-sm text-slate-300 leading-relaxed">
            Selecciona tu país de la lista (o introduce el prefijo manualmente) y escribe tu número de teléfono móvil vinculado a tu cuenta activa de WhatsApp.
          </p>

          {/* Interactive Visual Mockup */}
          <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
            <div className="text-[11px] font-mono text-slate-400 flex items-center justify-between">
              <span>Formato admitido:</span>
              <span className="text-[#2ee6a8]">Internacional directo (E.164)</span>
            </div>
            
            <div className="flex items-center rounded-lg bg-[#0b111a] border border-[#dceaff]/30 p-2.5 gap-2">
              <span className="text-sm bg-slate-900 px-2 py-1 rounded border border-slate-800 text-[#dceaff] font-mono font-semibold">
                🇲🇽 +52
              </span>
              <span className="font-mono text-white text-sm tracking-wider">
                555 123 4567
              </span>
            </div>

            <ul className="text-xs text-slate-400 space-y-1.5 pt-1">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#2ee6a8] shrink-0" />
                <span>Escribe el número directo o usa <strong>+</strong> para detectar el país automáticamente.</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#2ee6a8] shrink-0" />
                <span>No incluyas ceros iniciales innecesarios.</span>
              </li>
            </ul>
          </div>

          <div className="flex items-center gap-2 p-3 rounded-lg bg-slate-900/80 border border-slate-800 text-xs text-slate-400">
            <Lock className="w-4 h-4 text-[#2ee6a8] shrink-0" />
            <span>Las llaves Signal de tu sesión se guardan únicamente en tu base local.</span>
          </div>
        </div>
      ),
    },
    {
      stepNumber: '02',
      title: 'Generación del código orbital',
      subtitle: 'Solicitud segura de 8 caracteres',
      content: (
        <div className="space-y-4">
          <p className="text-sm text-slate-300 leading-relaxed">
            Al pulsar <strong>«Siguiente»</strong>, Hylium Bot abre una conexión cifrada con WhatsApp y solicita un código único de 8 caracteres agrupados en 4 y 4.
          </p>

          {/* Interactive Orbit mini animation */}
          <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 flex flex-col items-center justify-center relative overflow-hidden">
            <div className="relative w-24 h-24 flex items-center justify-center mb-3">
              <svg className="orbit_ring w-full h-full" viewBox="0 0 100 100">
                <circle
                  className="orbit_path active"
                  cx="50"
                  cy="50"
                  r="38"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
              <span className="orbit_hub" />
              <div className="absolute font-mono text-[10px] font-bold text-[#dceaff] top-1">K</div>
              <div className="absolute font-mono text-[10px] font-bold text-[#dceaff] bottom-1">9</div>
              <div className="absolute font-mono text-[10px] font-bold text-[#dceaff] left-1">X</div>
              <div className="absolute font-mono text-[10px] font-bold text-[#dceaff] right-1">2</div>
            </div>

            <div className="flex items-center gap-1.5 font-mono text-base font-bold text-[#dceaff]">
              <span className="px-2 py-1 rounded bg-[#0b111a] border border-[#dceaff]/30">K</span>
              <span className="px-2 py-1 rounded bg-[#0b111a] border border-[#dceaff]/30">9</span>
              <span className="px-2 py-1 rounded bg-[#0b111a] border border-[#dceaff]/30">X</span>
              <span className="px-2 py-1 rounded bg-[#0b111a] border border-[#dceaff]/30">2</span>
              <span className="text-slate-600 px-1">—</span>
              <span className="px-2 py-1 rounded bg-[#0b111a] border border-[#dceaff]/30">M</span>
              <span className="px-2 py-1 rounded bg-[#0b111a] border border-[#dceaff]/30">4</span>
              <span className="px-2 py-1 rounded bg-[#0b111a] border border-[#dceaff]/30">P</span>
              <span className="px-2 py-1 rounded bg-[#0b111a] border border-[#dceaff]/30">7</span>
            </div>

            <span className="text-[11px] text-slate-500 font-mono mt-2">
              Válido durante 180 segundos con botón de copiado rápido
            </span>
          </div>

          <div className="p-3 rounded-lg bg-slate-900/60 border border-slate-800 text-xs text-slate-400">
            <span className="text-slate-200 font-medium">Consejo:</span> Puedes hacer clic en cualquiera de los cuadros o en <em>«Copiar código»</em> para copiarlo al portapapeles.
          </div>
        </div>
      ),
    },
    {
      stepNumber: '03',
      title: 'Abre WhatsApp en tu teléfono',
      subtitle: 'El paso clave: vincular con número en vez de QR',
      content: (
        <div className="space-y-4">
          <p className="text-sm text-slate-300 leading-relaxed">
            En tu teléfono móvil donde tienes tu WhatsApp instalado y abierto:
          </p>

          <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
            <div className="flex items-start gap-3">
              <div className="w-6 h-6 rounded-full bg-slate-800 text-[#dceaff] flex items-center justify-center text-xs font-mono font-bold shrink-0 mt-0.5">
                1
              </div>
              <div className="text-xs text-slate-300">
                Abre <strong>WhatsApp</strong> y ve a:
                <div className="mt-1 font-mono text-[11px] text-[#dceaff] bg-slate-900 p-1.5 rounded border border-slate-800">
                  Ajustes (⚙️) o Menú (⋮) → Dispositivos vinculados
                </div>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <div className="w-6 h-6 rounded-full bg-slate-800 text-[#dceaff] flex items-center justify-center text-xs font-mono font-bold shrink-0 mt-0.5">
                2
              </div>
              <div className="text-xs text-slate-300">
                Toca en <strong>«Vincular un dispositivo»</strong>.
              </div>
            </div>

            <div className="flex items-start gap-3">
              <div className="w-6 h-6 rounded-full bg-[#2ee6a8]/20 text-[#2ee6a8] border border-[#2ee6a8]/40 flex items-center justify-center text-xs font-mono font-bold shrink-0 mt-0.5">
                ★
              </div>
              <div className="text-xs text-slate-200">
                <span className="text-[#2ee6a8] font-semibold">¡Importante!</span> Cuando aparezca la cámara para escanear QR, <strong className="text-white underline decoration-[#2ee6a8] underline-offset-4">mira la parte inferior</strong> y pulsa:
                <div className="mt-1.5 p-2 rounded-lg bg-[#2ee6a8]/10 border border-[#2ee6a8]/30 text-white font-medium text-center shadow-[0_0_12px_rgba(46,230,168,0.15)]">
                  «Vincular con el número de teléfono»
                </div>
              </div>
            </div>
          </div>
        </div>
      ),
    },
    {
      stepNumber: '04',
      title: 'Sesión guardada y Bot Activo',
      subtitle: 'Listo para ejecutar comandos en tu servidor',
      content: (
        <div className="space-y-4">
          <p className="text-sm text-slate-300 leading-relaxed">
            Una vez que introduces los 8 caracteres en tu teléfono, Hylium Bot queda conectado de forma persistente en tu servidor local y comienza a escuchar tus comandos.
          </p>

          <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
            <div className="flex items-center gap-2 text-[#2ee6a8] text-xs font-semibold">
              <ShieldCheck className="w-4 h-4" />
              <span>Persistencia local autoalojada</span>
            </div>

            <div className="text-xs text-slate-300 space-y-2">
              <p>
                Tu servidor almacena localmente en <code className="text-[#dceaff]">data/bot.sqlite</code>:
              </p>
              <div className="p-2.5 rounded bg-slate-900 border border-slate-800 font-mono text-[11px] text-slate-300 space-y-1">
                <div className="text-[#2ee6a8]">✓ Sesión y llaves Signal en SQLite</div>
                <div className="text-[#2ee6a8]">✓ Comandos personalizados (! o /)</div>
                <div className="text-[#dceaff]">✓ Historial de ejecuciones y latencia</div>
              </div>
            </div>
          </div>

          <div className="text-xs text-slate-400 text-center">
            Prueba enviando <strong>!ping</strong> o <strong>!ayuda</strong> en WhatsApp o desde la pestaña <strong>Comandos</strong>.
          </div>
        </div>
      ),
    },
  ];

  const deckCards = steps.map((step) => ({
    id: step.stepNumber,
    content: (
      <div className="space-y-3.5">
        <div>
          <span className="text-[10px] font-mono uppercase tracking-widest text-[#2ee6a8]">
            {step.stepNumber} · {step.subtitle}
          </span>
          <h3 className="text-base sm:text-lg font-bold text-white mt-0.5 leading-snug">
            {step.title}
          </h3>
        </div>
        {step.content}
      </div>
    ),
  }));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="relative w-full max-w-lg rounded-2xl bg-[#0b111a] border border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Modal Header */}
        <div className="px-6 pt-5 pb-4 border-b border-slate-800/80 flex items-center justify-between bg-[#06090e]/60">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-slate-900 border border-[#dceaff]/30 flex items-center justify-center text-[#dceaff]">
              <Sparkles className="w-3.5 h-3.5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white tracking-tight">
                Guía de Vinculación Paso a Paso
              </h2>
              <p className="text-[11px] text-slate-400">
                Desliza cada tarjeta o avanza con los botones
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
            title="Cerrar tutorial"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Step Indicator Progress Bar */}
        <div className="px-6 py-3 bg-slate-950/80 border-b border-slate-800/50 flex items-center justify-between">
          <div className="flex items-center gap-2">
            {steps.map((s, index) => (
              <button
                key={s.stepNumber}
                type="button"
                onClick={() => setCurrentStep(index)}
                className={`flex items-center gap-1 text-xs font-mono px-2.5 py-1 rounded-md transition cursor-pointer ${
                  currentStep === index
                    ? 'bg-[#dceaff]/15 text-[#dceaff] border border-[#dceaff]/30 font-bold'
                    : currentStep > index
                    ? 'text-[#2ee6a8] hover:bg-slate-900'
                    : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                <span>{s.stepNumber}</span>
                <span className="hidden sm:inline text-[10px]">
                  {index === 0 && 'Número'}
                  {index === 1 && 'Código'}
                  {index === 2 && 'WhatsApp'}
                  {index === 3 && 'Finalizar'}
                </span>
              </button>
            ))}
          </div>
          <span className="text-[11px] font-mono text-slate-500">
            {currentStep + 1} de {steps.length}
          </span>
        </div>

        {/* Swipe Deck Body */}
        <div className="px-5 py-5 overflow-y-auto overflow-x-hidden flex-1">
          <SwipeDeck
            cards={deckCards}
            activeIndex={currentStep}
            onIndexChange={setCurrentStep}
            onComplete={() => {
              onClose();
              if (onStartPairing) onStartPairing();
            }}
          />
        </div>

        {/* Footer Navigation */}
        <div className="p-4 px-6 border-t border-slate-800/80 bg-[#06090e]/80 flex items-center justify-between">
          <button
            onClick={() => setCurrentStep((s) => Math.max(0, s - 1))}
            disabled={currentStep === 0}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-400 hover:text-white disabled:opacity-30 disabled:hover:text-slate-400 transition"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>Anterior</span>
          </button>

          {currentStep < steps.length - 1 ? (
            <button
              onClick={() => setCurrentStep((s) => Math.min(steps.length - 1, s + 1))}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[#dceaff] text-[#06090e] hover:bg-white transition shadow-[0_0_12px_rgba(220,234,255,0.2)] active:scale-95"
            >
              <span>Siguiente</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          ) : (
            <button
              onClick={() => {
                onClose();
                if (onStartPairing) onStartPairing();
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[#2ee6a8] text-[#06090e] hover:bg-[#2ee6a8]/90 transition shadow-[0_0_16px_rgba(46,230,168,0.3)] active:scale-95"
            >
              <span>¡Entendido, comenzar!</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
