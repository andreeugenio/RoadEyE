import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import Database from "better-sqlite3";
import morgan from "morgan";
import cors from "cors";

const db = new Database("roadeye.db");

// --- Migrations v3.0 ---
db.exec(`
  -- Tabela principal de detecções (expandida)
  CREATE TABLE IF NOT EXISTS deteccoes (
    id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
    imagem_base64 TEXT,
    thumbnail_base64 TEXT,
    latitude REAL,
    longitude REAL,
    nivel_risco TEXT CHECK(nivel_risco IN ('baixo','medio','alto','critico')),
    resumo_geral TEXT,
    condicao_pavimento TEXT,
    visibilidade TEXT,
    sinalizacoes TEXT NOT NULL DEFAULT '[]',  -- JSON array
    placas_detectadas TEXT DEFAULT '[]',       -- JSON array de strings
    tempo_analise_ms INTEGER,
    versao_modelo TEXT DEFAULT 'gemini-3-flash-preview',
    sincronizado INTEGER DEFAULT 1            -- 0 = pendente sync offline
  );

  -- Tabela de alertas
  CREATE TABLE IF NOT EXISTS alertas (
    id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    deteccao_id TEXT REFERENCES deteccoes(id) ON DELETE CASCADE,
    tipo TEXT CHECK(tipo IN ('critico','aviso','info')),
    mensagem TEXT NOT NULL,
    lido INTEGER DEFAULT 0,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  -- Índices para performance
  CREATE INDEX IF NOT EXISTS idx_deteccoes_timestamp ON deteccoes(timestamp DESC);
  CREATE INDEX IF NOT EXISTS idx_deteccoes_nivel_risco ON deteccoes(nivel_risco);
  CREATE INDEX IF NOT EXISTS idx_alertas_lido ON alertas(lido);
`);

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(cors());
  app.use(morgan('[:method] :url :status :response-time ms'));
  app.use(express.json({ limit: '50mb' }));

  // --- API Endpoints ---

  // Listar detecções com paginação e filtros
  app.get("/api/deteccoes", (req, res) => {
    const { page = 1, limit = 20, risco, placa } = req.query;
    const offset = (Number(page) - 1) * Number(limit);
    
    let query = "SELECT * FROM deteccoes";
    const params: any[] = [];
    const conditions: string[] = [];

    if (risco) {
      conditions.push("nivel_risco = ?");
      params.push(risco);
    }

    if (placa) {
      conditions.push("placas_detectadas LIKE ?");
      params.push(`%${placa}%`);
    }

    if (conditions.length > 0) {
      query += " WHERE " + conditions.join(" AND ");
    }

    query += " ORDER BY timestamp DESC LIMIT ? OFFSET ?";
    params.push(Number(limit), offset);

    try {
      const rows = db.prepare(query).all(...params);
      res.json(rows);
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: "Erro ao buscar detecções" });
    }
  });

  // Salvar nova detecção (Processada no Frontend)
  app.post("/api/deteccoes", async (req, res) => {
    const { analysis, thumbnail_base64, latitude, longitude } = req.body;
    const startTime = Date.now();

    try {
      // Inserir no banco com valores padrão para evitar violações de restrição
      const insertStmt = db.prepare(`
        INSERT INTO deteccoes (
          imagem_base64, thumbnail_base64, latitude, longitude, 
          nivel_risco, resumo_geral, condicao_pavimento, visibilidade, 
          sinalizacoes, placas_detectadas, tempo_analise_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const info = insertStmt.run(
        null,
        thumbnail_base64,
        latitude || 0,
        longitude || 0,
        analysis.nivel_risco_via || 'baixo',
        analysis.resumo_geral || 'Sem resumo disponível',
        analysis.condicao_pavimento || 'regular',
        analysis.visibilidade || 'boa',
        JSON.stringify(analysis.sinalizacoes || []),
        JSON.stringify(analysis.ocr_placas_veiculos || []),
        0 // Tempo de análise agora é medido no frontend se necessário
      );

      const deteccaoId = info.lastInsertRowid;

      // Gerar alertas automáticos baseados nas regras
      const alertas: any[] = [];
      
      if (analysis.nivel_risco_via === 'critico') {
        alertas.push({ tipo: 'critico', mensagem: `RISCO CRÍTICO DETECTADO: ${analysis.resumo_geral}` });
      }

      (analysis.sinalizacoes || []).forEach((s: any) => {
        if (s.condicao === 'danificada') {
          alertas.push({ tipo: 'aviso', mensagem: `Sinalização danificada: ${s.tipo}` });
        }
      });

      if (analysis.condicao_pavimento === 'pessimo') {
        alertas.push({ tipo: 'aviso', mensagem: "Pavimento em estado péssimo detectado." });
      }

      if (analysis.visibilidade === 'muito_reduzida') {
        alertas.push({ tipo: 'info', mensagem: "Visibilidade muito reduzida na via." });
      }

      const alertStmt = db.prepare("INSERT INTO alertas (deteccao_id, tipo, mensagem) VALUES (?, ?, ?)");
      alertas.forEach(a => alertStmt.run(deteccaoId, a.tipo, a.mensagem));

      res.status(201).json({ 
        id: deteccaoId, 
        analysis, 
        alertas
      });
    } catch (error) {
      console.error("ERRO NO SALVAMENTO:", error);
      res.status(500).json({ 
        error: error instanceof Error ? error.message : "Erro interno no servidor ao salvar detecção." 
      });
    }
  });

  // Deletar detecção
  app.delete("/api/deteccoes/:id", (req, res) => {
    try {
      db.prepare("DELETE FROM deteccoes WHERE id = ?").run(req.params.id);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ error: "Erro ao deletar detecção" });
    }
  });

  // Listar alertas
  app.get("/api/alertas", (req, res) => {
    const { lido } = req.query;
    let query = "SELECT * FROM alertas";
    if (lido !== undefined) {
      query += ` WHERE lido = ${lido === 'true' ? 1 : 0}`;
    }
    query += " ORDER BY timestamp DESC";
    try {
      const rows = db.prepare(query).all();
      res.json(rows);
    } catch (error) {
      res.status(500).json({ error: "Erro ao buscar alertas" });
    }
  });

  // Marcar alerta como lido
  app.patch("/api/alertas/:id/lido", (req, res) => {
    try {
      db.prepare("UPDATE alertas SET lido = 1 WHERE id = ?").run(req.params.id);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ error: "Erro ao atualizar alerta" });
    }
  });

  // Marcar todos como lidos
  app.patch("/api/alertas/lido-todos", (req, res) => {
    try {
      db.prepare("UPDATE alertas SET lido = 1").run();
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ error: "Erro ao atualizar alertas" });
    }
  });

  // Analytics: Resumo KPIs
  app.get("/api/analytics/resumo", (req, res) => {
    try {
      const total = db.prepare("SELECT COUNT(*) as count FROM deteccoes").get() as any;
      const riscoMedio = db.prepare(`
        SELECT 
          AVG(CASE nivel_risco 
            WHEN 'baixo' THEN 1 
            WHEN 'medio' THEN 2 
            WHEN 'alto' THEN 3 
            WHEN 'critico' THEN 4 
          END) as avg_risco 
        FROM deteccoes
      `).get() as any;
      
      const danificadas = db.prepare("SELECT COUNT(*) as count FROM deteccoes WHERE sinalizacoes LIKE '%danificada%'").get() as any;
      
      res.json({
        total_deteccoes: total.count,
        risco_medio: riscoMedio.avg_risco || 0,
        sinalizacoes_danificadas: danificadas.count
      });
    } catch (error) {
      res.status(500).json({ error: "Erro ao buscar analytics" });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`RoadEye Server v3.0 running on http://localhost:${PORT}`);
  });
}

startServer();
