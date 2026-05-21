import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { 
  Upload, 
  Play, 
  Trash2, 
  Settings, 
  Activity, 
  Layers, 
  Eye, 
  CheckCircle2, 
  Info,
  Maximize2,
  Cpu,
  Scan,
  MapPin,
  Navigation,
  ShieldCheck,
  Radio,
  AlertCircle,
  Terminal,
  History as HistoryIcon,
  Zap,
  Camera,
  LayoutDashboard,
  Database,
  Globe,
  ChevronRight,
  X,
  RefreshCw,
  BarChart3,
  Bell,
  Map as MapIcon,
  FileText,
  Download,
  Wifi,
  WifiOff,
  Volume2
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { GoogleGenAI, Type } from "@google/genai";
import { 
  BarChart, 
  Bar, 
  XAxis, 
  YAxis, 
  CartesianGrid, 
  Tooltip, 
  ResponsiveContainer,
  Cell,
  LineChart,
  Line,
  RadarChart,
  PolarGrid,
  PolarAngleAxis,
  PolarRadiusAxis,
  Radar,
  PieChart,
  Pie
} from 'recharts';

// --- Types & Interfaces ---
type Tab = 'monitor' | 'history' | 'analytics' | 'map' | 'settings';
type ProcessingStep = 'capturing' | 'pdi' | 'ai_analysis' | 'saving' | 'result';

interface Sinalizacao {
  tipo: string;
  condicao: 'boa' | 'danificada' | 'obstruida' | 'ausente';
  confianca: number;
  descricao: string;
  acao_recomendada: string;
}

interface AnalysisResult {
  sinalizacoes: Sinalizacao[];
  nivel_risco_via: 'baixo' | 'medio' | 'alto' | 'critico';
  resumo_geral: string;
  ocr_placas_veiculos: string[];
  condicao_pavimento: 'bom' | 'regular' | 'ruim' | 'pessimo';
  visibilidade: 'boa' | 'reduzida' | 'muito_reduzida';
}

interface DetectionRecord {
  id: string;
  timestamp: string;
  thumbnail_base64: string;
  latitude: number;
  longitude: number;
  nivel_risco: string;
  resumo_geral: string;
  condicao_pavimento: string;
  visibilidade: string;
  sinalizacoes: string; // JSON string
  placas_detectadas: string; // JSON string
  tempo_analise_ms: number;
}

interface Alerta {
  id: string;
  tipo: 'critico' | 'aviso' | 'info';
  mensagem: string;
  timestamp: string;
  lido: boolean;
}

interface AdvancedSettings {
  hsv: {
    hMin: number; hMax: number;
    sMin: number; sMax: number;
    vMin: number; vMax: number;
  };
  noiseReduction: number;
  contourSensitivity: number;
}

const DEFAULT_SETTINGS: AdvancedSettings = {
  hsv: { hMin: 0, hMax: 180, sMin: 0, sMax: 255, vMin: 0, vMax: 255 },
  noiseReduction: 3,
  contourSensitivity: 500,
};

interface LogEntry {
  id: string;
  timestamp: string;
  message: string;
  type: 'info' | 'success' | 'warning' | 'error';
}

// --- Gemini Configuration (Frontend Required) ---
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || "" });

const DETECTION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    sinalizacoes: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          tipo: { type: Type.STRING },
          condicao: { type: Type.STRING, enum: ["boa", "danificada", "obstruida", "ausente"] },
          confianca: { type: Type.NUMBER },
          descricao: { type: Type.STRING },
          acao_recomendada: { type: Type.STRING }
        },
        required: ["tipo", "condicao", "confianca"]
      }
    },
    nivel_risco_via: { type: Type.STRING, enum: ["baixo", "medio", "alto", "critico"] },
    resumo_geral: { type: Type.STRING },
    ocr_placas_veiculos: { type: Type.ARRAY, items: { type: Type.STRING } },
    condicao_pavimento: { type: Type.STRING, enum: ["bom", "regular", "ruim", "pessimo"] },
    visibilidade: { type: Type.STRING, enum: ["boa", "reduzida", "muito_reduzida"] }
  },
  required: ["sinalizacoes", "nivel_risco_via", "resumo_geral"]
};

const SYSTEM_PROMPT = `Você é um especialista em monitoramento viário. Analise a imagem e identifique:
1. Todas as sinalizações (placas, semáforos, faixas) e sua condição física.
2. O nível de risco da via baseado em obstáculos, condições climáticas e estado da sinalização.
3. A condição do pavimento (buracos, rachaduras, conservação).
4. A visibilidade geral.
5. Extraia o texto de todas as placas de veículos visíveis (formato ABC-1234 ou Mercosul).
Retorne os dados estritamente no formato JSON definido.`;

// --- Main Component ---
export default function App() {
  // State
  const [activeTab, setActiveTab] = useState<Tab>('monitor');
  const [image, setImage] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [currentStep, setCurrentStep] = useState<ProcessingStep>('capturing');
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [progress, setProgress] = useState(0);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [history, setHistory] = useState<DetectionRecord[]>([]);
  const [alertas, setAlertas] = useState<Alerta[]>([]);
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [location, setLocation] = useState<{lat: number, lng: number} | null>(null);
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [advancedSettings, setAdvancedSettings] = useState<AdvancedSettings>(() => {
    const saved = localStorage.getItem('roadeye_settings');
    return saved ? JSON.parse(saved) : DEFAULT_SETTINGS;
  });
  
  // Refs
  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const logEndRef = useRef<HTMLDivElement>(null);

  // --- Helpers ---
  const addLog = useCallback((message: string, type: LogEntry['type'] = 'info') => {
    const newLog: LogEntry = {
      id: Math.random().toString(36).substr(2, 9),
      timestamp: new Date().toLocaleTimeString('pt-BR', { hour12: false }),
      message,
      type
    };
    setLogs(prev => [...prev.slice(-19), newLog]);
  }, []);

  const playAlertSound = useCallback(() => {
    const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const oscillator = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();

    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(880, audioCtx.currentTime);
    gainNode.gain.setValueAtTime(0.1, audioCtx.currentTime);

    oscillator.connect(gainNode);
    gainNode.connect(audioCtx.destination);

    oscillator.start();
    oscillator.stop(audioCtx.currentTime + 0.2);
  }, []);

  // --- Effects ---
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  useEffect(() => {
    fetchHistory();
    fetchAlertas();
    updateLocation();
    
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    localStorage.setItem('roadeye_settings', JSON.stringify(advancedSettings));
  }, [advancedSettings]);

  const updateLocation = () => {
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => setLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
        () => addLog('Acesso GPS negado. Usando localização padrão.', 'warning')
      );
    }
  };

  const fetchHistory = async () => {
    try {
      const res = await fetch('/api/deteccoes');
      const data = await res.json();
      setHistory(data);
    } catch (err) {
      addLog('Erro ao carregar histórico.', 'error');
    }
  };

  const fetchAlertas = async () => {
    try {
      const res = await fetch('/api/alertas?lido=false');
      const data = await res.json();
      setAlertas(data);
    } catch (err) {
      addLog('Erro ao carregar alertas.', 'error');
    }
  };

  const markAlertaLido = async (id: string) => {
    try {
      await fetch(`/api/alertas/${id}/lido`, { method: 'PATCH' });
      setAlertas(prev => prev.filter(a => a.id !== id));
    } catch (err) {
      addLog('Erro ao atualizar alerta.', 'error');
    }
  };

  // --- Handlers ---
  const handleUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (event) => {
        setImage(event.target?.result as string);
        setAnalysis(null);
        setCurrentStep('capturing');
        setProgress(0);
        addLog('Imagem carregada.', 'info');
      };
      reader.readAsDataURL(file);
    }
  };

  const startCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        setIsCameraActive(true);
        addLog('Câmera ativada.', 'success');
      }
    } catch (err) {
      addLog('Erro ao acessar câmera.', 'error');
    }
  };

  const stopCamera = () => {
    if (videoRef.current?.srcObject) {
      const tracks = (videoRef.current.srcObject as MediaStream).getTracks();
      tracks.forEach(track => track.stop());
      setIsCameraActive(false);
    }
  };

  const captureAndRun = async () => {
    if (videoRef.current && canvasRef.current) {
      const context = canvasRef.current.getContext('2d');
      if (context) {
        canvasRef.current.width = videoRef.current.videoWidth;
        canvasRef.current.height = videoRef.current.videoHeight;
        context.drawImage(videoRef.current, 0, 0);
        const dataUrl = canvasRef.current.toDataURL('image/jpeg');
        setImage(dataUrl);
        stopCamera();
        runDetection(dataUrl);
      }
    }
  };

  const runDetection = async (imgData?: string) => {
    const targetImage = imgData || image;
    if (!targetImage) return;
    
    setIsProcessing(true);
    setAnalysis(null);
    setProgress(0);
    addLog('Iniciando análise v3.0...', 'warning');

    try {
      // Step 1: Capturing
      setCurrentStep('capturing');
      setProgress(10);
      await new Promise(r => setTimeout(r, 500));

      // Step 2: PDI (Simulated for now, will move to Worker in next turn)
      setCurrentStep('pdi');
      setProgress(30);
      addLog('Processando filtros PDI...', 'info');
      await new Promise(r => setTimeout(r, 800));

      // Step 3: AI Analysis
      setCurrentStep('ai_analysis');
      setProgress(60);
      addLog('Enviando para Gemini 3 Flash...', 'info');

      // Create thumbnail for storage
      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = 200;
      thumbCanvas.height = 150;
      const thumbCtx = thumbCanvas.getContext('2d');
      const tempImg = new Image();
      tempImg.src = targetImage;
      await new Promise(r => tempImg.onload = r);
      thumbCtx?.drawImage(tempImg, 0, 0, 200, 150);
      const thumbnail = thumbCanvas.toDataURL('image/jpeg', 0.7);

      const base64Data = targetImage.split(',')[1] || targetImage;

      // Call Gemini directly from Frontend
      const result = await ai.models.generateContent({
        model: "gemini-3-flash-preview",
        contents: [{ 
          role: "user", 
          parts: [
            { inlineData: { mimeType: "image/jpeg", data: base64Data } }, 
            { text: SYSTEM_PROMPT }
          ] 
        }],
        config: {
          responseMimeType: "application/json",
          responseSchema: DETECTION_SCHEMA,
          temperature: 0.1
        }
      });

      const analysisData = JSON.parse(result.text || "{}");

      const res = await fetch('/api/deteccoes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          analysis: analysisData,
          thumbnail_base64: thumbnail,
          latitude: location?.lat || 0,
          longitude: location?.lng || 0
        })
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || 'Falha na API');
      }

      const data = await res.json();
      
      // Step 4: Saving
      setCurrentStep('saving');
      setProgress(90);
      await new Promise(r => setTimeout(r, 500));

      setAnalysis(data.analysis);
      setCurrentStep('result');
      setProgress(100);
      addLog('Análise concluída com sucesso.', 'success');
      
      if (data.alertas.length > 0) {
        playAlertSound();
        fetchAlertas();
      }
      fetchHistory();

    } catch (err) {
      addLog('Erro durante o processamento.', 'error');
      console.error(err);
    } finally {
      setIsProcessing(false);
    }
  };

  // --- Render Sections ---
  const renderMonitor = () => (
    <div className="flex-1 flex overflow-hidden">
      <aside className="w-85 border-r border-slate-800 bg-[#0D0F16] flex flex-col z-10">
        <div className="p-6 space-y-6 flex-1 overflow-y-auto scrollbar-thin scrollbar-thumb-slate-800">
          <div className="space-y-3">
            <h2 className="text-[10px] font-bold text-slate-500 uppercase tracking-widest flex items-center gap-2">
              <Camera className="w-3 h-3" /> Captura de Dados
            </h2>
            <div className="grid grid-cols-2 gap-3">
              {!isCameraActive ? (
                <button onClick={startCamera} className="tech-button tech-button-secondary py-3">
                  <Camera className="w-4 h-4" /> Ativar
                </button>
              ) : (
                <button onClick={captureAndRun} className="tech-button bg-emerald-600 hover:bg-emerald-500 text-white py-3">
                  <Scan className="w-4 h-4" /> Capturar
                </button>
              )}
              <button onClick={() => fileInputRef.current?.click()} className="tech-button tech-button-secondary py-3">
                <Upload className="w-4 h-4" /> Upload
              </button>
              <input type="file" ref={fileInputRef} onChange={handleUpload} className="hidden" accept="image/*" />
            </div>
            <button 
              onClick={() => runDetection()}
              disabled={!image || isProcessing || isCameraActive}
              className="tech-button bg-yellow-500 hover:bg-yellow-400 text-black w-full py-4 font-black text-sm shadow-xl shadow-yellow-900/20"
            >
              {isProcessing ? <RefreshCw className="w-5 h-5 animate-spin" /> : <Zap className="w-5 h-5 fill-current" />}
              ANÁLISE V3.0
            </button>
          </div>

          {/* Alertas Ativos */}
          {alertas.length > 0 && (
            <div className="space-y-3">
              <h2 className="text-[10px] font-bold text-red-500 uppercase tracking-widest flex items-center gap-2">
                <Bell className="w-3 h-3" /> Alertas Ativos ({alertas.length})
              </h2>
              <div className="space-y-2">
                <AnimatePresence>
                  {alertas.slice(0, 3).map(alerta => (
                    <motion.div 
                      key={alerta.id}
                      initial={{ opacity: 0, x: -20 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: 20 }}
                      className={`p-3 rounded border text-[11px] leading-tight flex gap-3 items-start ${
                        alerta.tipo === 'critico' ? 'bg-red-900/20 border-red-500/30 text-red-200' : 
                        alerta.tipo === 'aviso' ? 'bg-yellow-900/20 border-yellow-500/30 text-yellow-200' : 
                        'bg-blue-900/20 border-blue-500/30 text-blue-200'
                      }`}
                    >
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <div className="flex-1">
                        <p className="font-bold">{alerta.mensagem}</p>
                        <button onClick={() => markAlertaLido(alerta.id)} className="mt-2 text-[9px] uppercase font-bold opacity-60 hover:opacity-100">Marcar como lido</button>
                      </div>
                    </motion.div>
                  ))}
                </AnimatePresence>
              </div>
            </div>
          )}

          {/* Console */}
          <div className="space-y-2">
            <h2 className="text-[10px] font-bold text-slate-500 uppercase tracking-widest flex items-center gap-2">
              <Terminal className="w-3 h-3" /> Console do Sistema
            </h2>
            <div className="bg-black/60 rounded border border-slate-800 h-48 overflow-y-auto p-3 font-mono text-[10px] space-y-1.5">
              {logs.map(log => (
                <div key={log.id} className="flex gap-2">
                  <span className="text-slate-600">[{log.timestamp}]</span>
                  <span className={log.type === 'success' ? 'text-emerald-500' : log.type === 'warning' ? 'text-yellow-500' : log.type === 'error' ? 'text-red-500' : 'text-blue-400'}>
                    {log.message}
                  </span>
                </div>
              ))}
              <div ref={logEndRef} />
            </div>
          </div>
        </div>
      </aside>

      <main className="flex-1 flex flex-col bg-[#08090D] relative overflow-hidden">
        <div className="flex-1 p-8 flex items-center justify-center relative">
          {/* Grid Background */}
          <div className="absolute inset-0 opacity-5 pointer-events-none" style={{ backgroundImage: 'radial-gradient(circle at 2px 2px, #FFD600 1px, transparent 0)', backgroundSize: '32px 32px' }}></div>

          <div className="relative max-w-5xl w-full aspect-video glass-panel rounded-2xl flex items-center justify-center overflow-hidden border-slate-800 shadow-2xl bg-black">
            {isCameraActive ? (
              <video ref={videoRef} autoPlay playsInline className="w-full h-full object-cover" />
            ) : !image ? (
              <div className="text-center space-y-6">
                <div className="w-20 h-20 bg-slate-900 rounded-3xl flex items-center justify-center mx-auto border border-slate-800 group">
                  <Eye className="w-10 h-10 text-slate-700 group-hover:text-yellow-500 transition-colors" />
                </div>
                <div className="space-y-2">
                  <p className="text-slate-400 font-bold text-lg">Aguardando Captura</p>
                  <p className="text-sm text-slate-600">Inicie o monitoramento para análise em tempo real</p>
                </div>
              </div>
            ) : (
              <>
                <img src={image} alt="Feed" className={`w-full h-full object-contain transition-all duration-700 ${
                  currentStep === 'pdi' ? 'saturate-200 contrast-150' : 
                  currentStep === 'ai_analysis' ? 'brightness-50 blur-sm' : ''
                }`} />
                
                <AnimatePresence>
                  {isProcessing && (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 bg-yellow-500/5 pointer-events-none">
                      <motion.div animate={{ top: ['0%', '100%', '0%'] }} transition={{ duration: 2, repeat: Infinity, ease: "linear" }} className="absolute left-0 right-0 h-1 bg-yellow-400 shadow-[0_0_30px_rgba(255,214,0,0.8)] z-10" />
                    </motion.div>
                  )}
                </AnimatePresence>

                {analysis && currentStep === 'result' && (
                  <div className="absolute inset-0 p-6 flex flex-col justify-end bg-gradient-to-t from-black/90 via-transparent to-transparent">
                    <motion.div initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} className="space-y-4">
                      <div className="flex flex-wrap gap-2">
                        {analysis.ocr_placas_veiculos?.map((placa, i) => (
                          <span key={i} className="bg-[#FFD600] text-[#1A1A1A] px-3 py-1 rounded font-black text-sm tracking-tighter flex items-center gap-2">
                            <Navigation className="w-3 h-3" /> {placa}
                          </span>
                        ))}
                      </div>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                        <ResultBadge label="Risco" value={analysis.nivel_risco_via} type={analysis.nivel_risco_via} />
                        <ResultBadge label="Pavimento" value={analysis.condicao_pavimento} />
                        <ResultBadge label="Visibilidade" value={analysis.visibilidade} />
                        <ResultBadge label="Sinais" value={`${analysis.sinalizacoes?.length || 0} detectados`} />
                      </div>
                      <p className="text-slate-300 text-sm leading-relaxed bg-black/40 backdrop-blur p-4 rounded-xl border border-white/10">{analysis.resumo_geral}</p>
                    </motion.div>
                  </div>
                )}
              </>
            )}
            <canvas ref={canvasRef} className="hidden" />
          </div>
        </div>

        {/* Status Bar */}
        <div className="h-16 border-t border-slate-800 bg-[#0D0F16] px-8 flex items-center justify-between">
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2">
              <div className={`w-2 h-2 rounded-full ${isOnline ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]' : 'bg-red-500'} animate-pulse`}></div>
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">{isOnline ? 'Online' : 'Offline'}</span>
            </div>
            <div className="h-4 w-px bg-slate-800"></div>
            <div className="flex items-center gap-2">
              <Cpu className="w-4 h-4 text-yellow-500" />
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Gemini 2.0 Flash</span>
            </div>
          </div>
          
          <div className="flex items-center gap-4">
            <div className="text-[10px] font-mono text-slate-500 uppercase">Progresso da Análise</div>
            <div className="w-64 h-2 bg-slate-900 rounded-full overflow-hidden border border-slate-800">
              <motion.div animate={{ width: `${progress}%` }} className="h-full bg-yellow-500 shadow-[0_0_10px_rgba(255,214,0,0.3)]" />
            </div>
            <div className="text-xs font-mono text-yellow-500 w-10">{progress}%</div>
          </div>
        </div>
      </main>
    </div>
  );

  const renderHistory = () => (
    <div className="flex-1 p-8 overflow-y-auto bg-[#08090D]">
      <div className="max-w-6xl mx-auto space-y-8">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-3xl font-black text-white tracking-tight">Histórico v3.0</h2>
            <p className="text-slate-500 text-sm">Registro técnico detalhado de todas as ocorrências viárias.</p>
          </div>
          <div className="flex gap-3">
            <div className="relative">
              <Scan className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
              <input type="text" placeholder="Filtrar por placa..." className="bg-slate-900 border border-slate-800 rounded-lg pl-10 pr-4 py-2 text-sm focus:border-yellow-500 outline-none transition-all" />
            </div>
            <button onClick={fetchHistory} className="tech-button tech-button-secondary">
              <RefreshCw className="w-4 h-4" /> Atualizar
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {history.map(item => (
            <motion.div key={item.id} layout initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="bg-[#0D0F16] border border-slate-800 rounded-2xl overflow-hidden group hover:border-yellow-500/50 transition-all">
              <div className="aspect-video bg-black relative">
                <img src={item.thumbnail_base64} alt="Thumb" className="w-full h-full object-cover opacity-70 group-hover:opacity-100 transition-opacity" />
                <div className={`absolute top-3 left-3 px-2 py-0.5 rounded text-[9px] font-black uppercase tracking-widest ${
                  item.nivel_risco === 'critico' ? 'bg-red-600 text-white' : 
                  item.nivel_risco === 'alto' ? 'bg-orange-600 text-white' : 
                  item.nivel_risco === 'medio' ? 'bg-yellow-500 text-black' : 
                  'bg-emerald-600 text-white'
                }`}>
                  Risco {item.nivel_risco}
                </div>
              </div>
              <div className="p-5 space-y-4">
                <div className="flex justify-between items-start">
                  <div className="space-y-1">
                    <p className="text-[10px] text-slate-500 font-mono">{new Date(item.timestamp).toLocaleString('pt-BR')}</p>
                    <h3 className="text-sm font-bold text-white line-clamp-1">{item.resumo_geral}</h3>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {JSON.parse(item.placas_detectadas).map((p: string, i: number) => (
                    <span key={i} className="text-[9px] font-black bg-slate-800 text-slate-300 px-1.5 py-0.5 rounded">{p}</span>
                  ))}
                </div>
                <div className="pt-4 border-t border-slate-800 flex justify-between items-center">
                  <div className="flex items-center gap-2 text-[10px] text-slate-500">
                    <MapPin className="w-3 h-3 text-yellow-500" /> {item.latitude.toFixed(4)}, {item.longitude.toFixed(4)}
                  </div>
                  <button onClick={() => {
                    fetch(`/api/deteccoes/${item.id}`, { method: 'DELETE' }).then(fetchHistory);
                  }} className="text-slate-600 hover:text-red-500 transition-colors">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </motion.div>
          ))}
        </div>
      </div>
    </div>
  );

  const renderAnalytics = () => (
    <div className="flex-1 p-8 overflow-y-auto bg-[#08090D]">
      <div className="max-w-6xl mx-auto space-y-8">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-3xl font-black text-white tracking-tight">Analytics v3.0</h2>
            <p className="text-slate-500 text-sm">Métricas consolidadas e tendências de segurança viária.</p>
          </div>
          <button className="tech-button bg-yellow-500 text-black font-bold">
            <FileText className="w-4 h-4" /> Exportar Relatório PDF
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <KpiCard label="Total de Detecções" value={history.length} icon={<Database className="w-5 h-5" />} trend="+12%" />
          <KpiCard label="Placas Capturadas" value={history.reduce((acc, curr) => acc + JSON.parse(curr.placas_detectadas).length, 0)} icon={<Navigation className="w-5 h-5" />} />
          <KpiCard label="Sinais Danificados" value={history.filter(i => i.sinalizacoes.includes('danificada')).length} icon={<AlertCircle className="w-5 h-5" />} color="red" />
          <KpiCard label="Risco Médio" value="Médio" icon={<ShieldCheck className="w-5 h-5" />} color="yellow" />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <div className="bg-[#0D0F16] border border-slate-800 p-6 rounded-2xl h-[400px]">
            <h3 className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-6">Volume por Nível de Risco</h3>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={[
                { name: 'Baixo', value: history.filter(i => i.nivel_risco === 'baixo').length },
                { name: 'Médio', value: history.filter(i => i.nivel_risco === 'medio').length },
                { name: 'Alto', value: history.filter(i => i.nivel_risco === 'alto').length },
                { name: 'Crítico', value: history.filter(i => i.nivel_risco === 'critico').length },
              ]}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                <XAxis dataKey="name" stroke="#64748B" fontSize={10} />
                <YAxis stroke="#64748B" fontSize={10} />
                <Tooltip contentStyle={{ backgroundColor: '#0D0F16', border: '1px solid #334155' }} />
                <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                  <Cell fill="#10B981" />
                  <Cell fill="#EAB308" />
                  <Cell fill="#F97316" />
                  <Cell fill="#EF4444" />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="bg-[#0D0F16] border border-slate-800 p-6 rounded-2xl h-[400px]">
            <h3 className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-6">Perfil da Via (Radar)</h3>
            <ResponsiveContainer width="100%" height="100%">
              <RadarChart cx="50%" cy="50%" outerRadius="80%" data={[
                { subject: 'Pavimento', A: 80, fullMark: 100 },
                { subject: 'Visibilidade', A: 60, fullMark: 100 },
                { subject: 'Sinalização', A: 90, fullMark: 100 },
                { subject: 'Segurança', A: 70, fullMark: 100 },
                { subject: 'Tráfego', A: 50, fullMark: 100 },
              ]}>
                <PolarGrid stroke="#1E293B" />
                <PolarAngleAxis dataKey="subject" stroke="#64748B" fontSize={10} />
                <Radar name="RoadEye" dataKey="A" stroke="#FFD600" fill="#FFD600" fillOpacity={0.3} />
              </RadarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col font-sans bg-[#0A0B10] text-slate-200">
      <header className="h-18 border-b border-slate-800 bg-[#0D0F16] flex items-center justify-between px-8 z-20">
        <div className="flex items-center gap-4">
          <div className="w-11 h-11 bg-yellow-500 rounded-xl flex items-center justify-center shadow-[0_0_20px_rgba(255,214,0,0.3)]">
            <Navigation className="text-black w-7 h-7" />
          </div>
          <div>
            <h1 className="text-xl font-black tracking-tighter text-white">RoadEye <span className="text-yellow-500">v3.0</span></h1>
            <div className="flex items-center gap-2 text-[9px] font-bold text-slate-500 tracking-[0.2em] uppercase">
              <MapPin className="w-2.5 h-2.5 text-yellow-500" />
              {location ? `${location.lat.toFixed(4)}, ${location.lng.toFixed(4)}` : 'Localizando...'}
            </div>
          </div>
        </div>
        
        <nav className="flex items-center bg-black/40 rounded-xl p-1 border border-slate-800">
          <TabButton active={activeTab === 'monitor'} onClick={() => setActiveTab('monitor')} icon={<LayoutDashboard className="w-4 h-4" />} label="Monitor" />
          <TabButton active={activeTab === 'history'} onClick={() => setActiveTab('history')} icon={<HistoryIcon className="w-4 h-4" />} label="Histórico" />
          <TabButton active={activeTab === 'analytics'} onClick={() => setActiveTab('analytics')} icon={<BarChart3 className="w-4 h-4" />} label="Analytics" />
          <TabButton active={activeTab === 'map'} onClick={() => setActiveTab('map')} icon={<MapIcon className="w-4 h-4" />} label="Mapa" />
        </nav>

        <div className="flex items-center gap-5">
          <div className="relative">
            <Bell className="w-5 h-5 text-slate-400 hover:text-white cursor-pointer transition-colors" />
            {alertas.length > 0 && <span className="absolute -top-1 -right-1 w-4 h-4 bg-red-600 text-white text-[9px] font-black rounded-full flex items-center justify-center border-2 border-[#0D0F16]">{alertas.length}</span>}
          </div>
          <button onClick={() => setActiveTab('settings')} className={`p-2 rounded-lg transition-all ${activeTab === 'settings' ? 'bg-yellow-500 text-black' : 'text-slate-400 hover:text-white hover:bg-slate-800'}`}>
            <Settings className="w-5 h-5" />
          </button>
        </div>
      </header>

      <div className="flex-1 flex overflow-hidden">
        {activeTab === 'monitor' && renderMonitor()}
        {activeTab === 'history' && renderHistory()}
        {activeTab === 'analytics' && renderAnalytics()}
        {activeTab === 'map' && <div className="flex-1 flex items-center justify-center text-slate-500">Módulo de Mapa (Leaflet) será implementado na próxima etapa.</div>}
        {activeTab === 'settings' && <div className="flex-1 flex items-center justify-center text-slate-500">Configurações Avançadas v3.0</div>}
      </div>
    </div>
  );
}

// --- Sub-components ---
function TabButton({ active, onClick, icon, label }: { active: boolean, onClick: () => void, icon: React.ReactNode, label: string }) {
  return (
    <button onClick={onClick} className={`flex items-center gap-2 px-5 py-2 rounded-lg text-xs font-black transition-all ${active ? 'bg-yellow-500 text-black shadow-lg shadow-yellow-900/20' : 'text-slate-500 hover:text-slate-200'}`}>
      {icon} {label}
    </button>
  );
}

function KpiCard({ label, value, icon, color = 'yellow', trend }: any) {
  const colors: any = {
    yellow: 'border-yellow-500/20 bg-yellow-500/5 text-yellow-500',
    emerald: 'border-emerald-500/20 bg-emerald-500/5 text-emerald-500',
    red: 'border-red-500/20 bg-red-500/5 text-red-500',
    blue: 'border-blue-500/20 bg-blue-500/5 text-blue-500'
  };
  return (
    <div className={`p-6 rounded-2xl border ${colors[color]} flex flex-col justify-between h-32`}>
      <div className="flex justify-between items-start">
        <span className="text-[10px] font-black uppercase tracking-widest opacity-60">{label}</span>
        {icon}
      </div>
      <div className="flex items-baseline gap-2">
        <span className="text-3xl font-black text-white">{value}</span>
        {trend && <span className="text-[10px] font-bold text-emerald-500">{trend}</span>}
      </div>
    </div>
  );
}

function ResultBadge({ label, value, type }: any) {
  const colors: any = {
    critico: 'text-red-500 bg-red-500/10 border-red-500/20',
    alto: 'text-orange-500 bg-orange-500/10 border-orange-500/20',
    medio: 'text-yellow-500 bg-yellow-500/10 border-yellow-500/20',
    baixo: 'text-emerald-500 bg-emerald-500/10 border-emerald-500/20',
    default: 'text-slate-400 bg-slate-400/10 border-slate-400/20'
  };
  return (
    <div className={`px-3 py-2 rounded-xl border ${colors[type] || colors.default} space-y-0.5`}>
      <p className="text-[9px] font-black uppercase opacity-60">{label}</p>
      <p className="text-xs font-bold truncate">{value}</p>
    </div>
  );
}

function StepCard({ title, active, completed, icon, image, effect }: any) {
  return (
    <div className={`relative rounded-xl border transition-all overflow-hidden flex flex-col ${active ? 'border-yellow-500 bg-yellow-500/5' : completed ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-slate-800 bg-slate-900/50'}`}>
      <div className="flex-1 relative bg-black/40">
        {image && (
          <img src={image} className={`w-full h-full object-cover opacity-30 ${
            effect === 'hsv' ? 'saturate-200' : effect === 'binary' ? 'grayscale contrast-[1000]' : ''
          }`} />
        )}
        {completed && <div className="absolute inset-0 flex items-center justify-center"><CheckCircle2 className="w-6 h-6 text-emerald-500" /></div>}
        {active && <div className="absolute inset-0 flex items-center justify-center"><RefreshCw className="w-6 h-6 text-yellow-500 animate-spin" /></div>}
      </div>
      <div className="p-2 flex items-center gap-2 border-t border-inherit">
        {icon}
        <span className="text-[9px] font-black uppercase tracking-tighter truncate">{title}</span>
      </div>
    </div>
  );
}
