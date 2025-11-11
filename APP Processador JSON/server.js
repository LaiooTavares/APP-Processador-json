// server.js
// Versão Final - Com gestão de histórico e ordenação garantida
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

// --- CONFIGURAÇÕES ---
const PORT = 3000;
const DB_PATH = path.join(__dirname, 'db.json');
const APP_URL = process.env.APP_URL || `http://localhost:${PORT}`;
const PASSWORD = 'RI-2025'; // IMPORTANTE: Altere esta senha para o que desejar.

// --- FUNÇÕES DO BANCO DE DADOS (db.json) ---
function readDb() {
    return new Promise((resolve, reject) => {
        fs.readFile(DB_PATH, 'utf8', (err, data) => {
            if (err) {
                if (err.code === 'ENOENT') return resolve({ config: {}, executions: [] });
                return reject(err);
            }
            try {
                const db = JSON.parse(data);
                db.config = db.config || {};
                db.executions = db.executions || [];
                resolve(db);
            } catch (e) {
                resolve({ config: {}, executions: [] });
            }
        });
    });
}

async function writeDb(db) {
    return new Promise((resolve, reject) => {
        fs.writeFile(DB_PATH, JSON.stringify(db, null, 2), 'utf8', (err) => {
            if (err) return reject(err);
            resolve();
        });
    });
}

async function addExecutionLog(logEntry) {
    const db = await readDb();
    db.executions.unshift(logEntry);
    db.executions = db.executions.slice(0, 50);
    await writeDb(db);
}


// --- FUNÇÃO DO WEBHOOK (Usada apenas para o teste manual) ---
function sendWebhook(dataToSend, webhookUrl) {
    return new Promise((resolve, reject) => {
        if (!webhookUrl) return resolve("Nenhum webhook de destino configurado.");
        
        const dataString = JSON.stringify(dataToSend);
        let url;
        try {
            url = new URL(webhookUrl);
        } catch (e) {
            return reject(new Error(`URL do Webhook de destino inválida: ${webhookUrl}`));
        }

        const options = {
            hostname: url.hostname, path: url.pathname, method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': dataString.length },
        };
        const protocol = url.protocol === 'https:' ? https : http;
        const req = protocol.request(options, (res) => {
            let body = '';
            res.on('data', (chunk) => body += chunk);
            res.on('end', () => {
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    resolve({ statusCode: res.statusCode, body });
                } else {
                    reject(new Error(`Webhook de destino respondeu com erro: ${res.statusCode}`));
                }
            });
        });
        req.on('error', (error) => reject(error));
        req.write(dataString);
        req.end();
    });
}

// --- LÓGICA DE TRANSFORMAÇÃO ---
function groupAvailability(data) {
    // Passo 1: Achatamento de dados para uma lista simples e completa
    const flatSchedule = [];
    let lastValidDate = null;
    let lastValidWeek = null;

    if (!Array.isArray(data)) {
        console.error("[LOG] Erro: Dados de entrada não são um array.");
        return [];
    }

    for (const day of data) {
        // Ignora dias nulos ou mal formados
        if (!day || typeof day !== 'object') continue;

        // Atualiza a última data válida encontrada
        if (day.Date && day.Week) {
            lastValidDate = day.Date;
            lastValidWeek = day.Week;
        }

        // Se tivermos uma data válida e uma lista de horários, processa-os
        if (lastValidDate && Array.isArray(day.AvaliableTimes)) {
            for (const timeSlot of day.AvaliableTimes) {
                // Apenas adiciona horários válidos com ID e hora de início
                if (timeSlot && timeSlot.professionalId && timeSlot.from) {
                    flatSchedule.push({
                        date: lastValidDate,
                        weekDay: lastValidWeek,
                        professionalId: String(timeSlot.professionalId), // Garante que o ID é uma string para agrupamento consistente
                        originalId: timeSlot.professionalId,
                        time: timeSlot.from
                    });
                }
            }
        }
    }
    
    // Passo 2: Agrupa a lista achatada por professionalId
    const groupedById = flatSchedule.reduce((acc, slot) => {
        // Se o profissional ainda não existe no nosso acumulador, cria-o
        if (!acc[slot.professionalId]) {
            acc[slot.professionalId] = {
                professionalId: slot.originalId,
                availability: {}
            };
        }
        // Se a data ainda não existe para este profissional, cria-a
        if (!acc[slot.professionalId].availability[slot.date]) {
            acc[slot.professionalId].availability[slot.date] = {
                weekDay: slot.weekDay,
                times: new Set() // Usa um Set para garantir horários únicos por dia
            };
        }
        // Adiciona o horário ao Set
        acc[slot.professionalId].availability[slot.date].times.add(slot.time);
        return acc;
    }, {});

    // Passo 3: Converte o objeto agrupado de volta para um array e ordena os horários
    const finalResult = Object.values(groupedById).map(prof => {
        for (const date in prof.availability) {
            prof.availability[date].times = Array.from(prof.availability[date].times).sort();
        }
        return prof;
    });

    return finalResult;
}

// Mapeamento de meses para a nova formatação
const MONTH_NAMES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

function formatByMonthAndWeek(professionalDataArray) {
    if (!professionalDataArray || professionalDataArray.length === 0) {
        return []; // Retorna um array vazio se não houver dados
    }

    const professionalData = professionalDataArray[0];
    const sortedDates = Object.keys(professionalData.availability).sort();

    const months = {}; // Objeto para agrupar por mês -> semana

    for (const dateString of sortedDates) {
        const dayInfo = professionalData.availability[dateString];
        const times = dayInfo.times;

        if (times.length === 0) {
            continue;
        }

        // Extrai informações da data
        const dateParts = dateString.split('-'); // Formato: YYYY-MM-DD
        const dayOfMonth = parseInt(dateParts[2], 10);
        const monthIndex = parseInt(dateParts[1], 10) - 1;
        const year = dateParts[0]; // <-- MUDANÇA: Captura o ano
        
        // Determina o nome do mês e a semana do mês
        const monthNameOnly = MONTH_NAMES[monthIndex]; // <-- MUDANÇA: Renomeado (era monthName)
        const monthYearKey = `${monthNameOnly} ${year}`; // <-- MUDANÇA: Nova chave (ex: "Maio 2025")

        const weekNumber = Math.floor((dayOfMonth - 1) / 7) + 1;
        const weekKey = `semana_${weekNumber}`;

        // Cria a estrutura aninhada se não existir
        if (!months[monthYearKey]) { // <-- MUDANÇA: Usa a nova chave com ano
            months[monthYearKey] = {};
        }
        if (!months[monthYearKey][weekKey]) { // <-- MUDANÇA: Usa a nova chave com ano
            months[monthYearKey][weekKey] = [];
        }

        // Formata a string de horário sem o mês
        const abbreviatedDay = dayInfo.weekDay.substring(0, 3);
        const timesString = times.join(', ');
        const formattedString = `${abbreviatedDay} dia ${dayOfMonth} as ${timesString}`;

        // Adiciona a string formatada ao local correto
        months[monthYearKey][weekKey].push(formattedString); // <-- MUDANÇA: Usa a nova chave com ano
    }

    // Transforma o objeto 'months' no formato final de array de resposta
    const finalResponse = [];
    for (const monthKey in months) { // <-- MUDANÇA: Renomeado (era monthName, agora é "Maio 2025")
        
        // Formata a chave para substituir espaço por underscore (ex: "Maio 2025" -> "Maio_2025")
        const formattedMonthKey = monthKey.replace(' ', '_'); // <-- MUDANÇA: Formata a chave final

        const dynamicKey = `horarios_por_semana_${formattedMonthKey}`; // <-- MUDANÇA: Usa a chave formatada
        const monthObject = {
            [dynamicKey]: months[monthKey] // Usa a chave original (monthKey) para acessar os dados
        };
        finalResponse.push(monthObject);
    }

    return finalResponse;
}

// --- CRIAÇÃO DO SERVIDOR HTTP ---
const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    
    // Rota da UI
    if (url.pathname === '/' && req.method === 'GET') {
        const filePath = path.join(__dirname, 'index.html');
        fs.readFile(filePath, (err, content) => {
            res.writeHead(err ? 500 : 200, { 'Content-Type': err ? 'text/plain; charset=utf-8' : 'text/html' });
            res.end(err ? 'Erro: Não foi possível carregar o arquivo index.html.' : content);
        });
    }
    // Rota de Health Check
    else if (url.pathname === '/healthz' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok' }));
    }
    // Rota de Login
    else if (url.pathname === '/api/login' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk.toString());
        req.on('end', () => {
            try {
                const { password } = JSON.parse(body);
                if (password === PASSWORD) {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ message: 'Login bem-sucedido!' }));
                } else {
                    res.writeHead(401, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ message: 'Senha incorreta.' }));
                }
            } catch (e) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ message: 'Requisição inválida.' }));
            }
        });
    }
    // Rota de Configuração (GET e POST)
    else if (url.pathname === '/api/config') {
        const db = await readDb();
        if (req.method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(db.config));
        } else if (req.method === 'POST') {
            let body = '';
            req.on('data', chunk => body += chunk.toString());
            req.on('end', async () => {
                db.config = JSON.parse(body);
                await writeDb(db);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ message: 'Configuração salva!' }));
            });
        }
    }
    // Rota de Teste da UI
    else if (url.pathname === '/api/transform' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk.toString());
        req.on('end', async () => { // Tornar a função assíncrona para usar await
            const logEntry = {
                id: Date.now(),
                timestamp: new Date().toISOString(),
                type: 'Teste de Interface',
                status: 'pending',
                error: null
            };
            try {
                const { data, filterId } = JSON.parse(body);
                let groupedData = groupAvailability(data);
                if (filterId) {
                    // FIX: Comparação robusta para evitar problemas de tipo (número vs texto)
                    groupedData = groupedData.filter(prof => String(prof.professionalId) === String(filterId));
                }
                const finalResult = formatByMonthAndWeek(groupedData);
                
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(finalResult));
                
                logEntry.status = 'success';
                // Adiciona o resultado ao log para visualização
                logEntry.result = finalResult; 
                const totalItems = finalResult.reduce((count, month) => count + Object.values(Object.values(month)[0]).reduce((weekCount, week) => weekCount + week.length, 0), 0);
                logEntry.details = `Teste da UI executado para ID=${filterId || 'todos'}. Itens retornados: ${totalItems}`;
            } catch (e) {
                logEntry.status = 'error';
                logEntry.error = e.message;
                if (!res.headersSent) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ message: e.message }));
                }
            } finally {
                // Adiciona o log da execução do teste
                await addExecutionLog(logEntry);
            }
        });
    }
    // API para buscar os logs de execução
    else if (url.pathname === '/api/executions' && req.method === 'GET') {
        const db = await readDb();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(db.executions));
    }
    // API para APAGAR execuções (individual ou todas)
    else if (url.pathname === '/api/executions' && req.method === 'DELETE') {
        const db = await readDb();
        const idToDelete = url.searchParams.get('id');

        if (idToDelete) {
            // Apagar individualmente
            db.executions = db.executions.filter(exec => exec.id !== parseInt(idToDelete, 10));
            await writeDb(db);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Execução apagada.' }));
        } else {
            // Apagar todas
            db.executions = [];
            await writeDb(db);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Histórico de execuções limpo.' }));
        }
    }
    // ROTA para enviar o teste para o webhook
    else if (url.pathname === '/api/send-test' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk.toString());
        req.on('end', async () => {
            const logEntry = {
                id: Date.now(),
                timestamp: new Date().toISOString(),
                type: 'Teste Manual',
                status: 'pending',
                error: null
            };
            try {
                const { data, webhookUrl } = JSON.parse(body);
                await sendWebhook(data, webhookUrl);
                logEntry.status = 'success';
                logEntry.details = `Teste enviado para ${webhookUrl}. Itens enviados: ${data.length}`;
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ message: 'Dados de teste enviados com sucesso!' }));
            } catch (e) {
                logEntry.status = 'error';
                logEntry.error = e.message;
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ message: e.message }));
            } finally {
                await addExecutionLog(logEntry);
            }
        });
    }
    // ENDPOINT para a UI saber qual é o domínio
    else if (url.pathname === '/api/env' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ appUrl: APP_URL }));
    }
    // ENDPOINT PRINCIPAL DE AUTOMAÇÃO
    else if (url.pathname === '/webhook' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk.toString());
        req.on('end', async () => {
            const logEntry = {
                id: Date.now(),
                timestamp: new Date().toISOString(),
                type: 'Produção',
                status: 'pending',
                error: null
            };

            try {
                const filterId = url.searchParams.get('professionalIdToFilter');
                const rawData = JSON.parse(body);

                // Adiciona o corpo da requisição ao log para visualização
                logEntry.requestBody = rawData; 

                let groupedData = groupAvailability(rawData);
                if (filterId) {
                    // FIX: Comparação robusta para evitar problemas de tipo (número vs texto)
                    groupedData = groupedData.filter(prof => String(prof.professionalId) === String(filterId));
                }

                const finalResult = formatByMonthAndWeek(groupedData);
                
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(finalResult));
                
                logEntry.status = 'success';
                // Adiciona o resultado ao log para visualização
                logEntry.result = finalResult; 
                const totalItems = finalResult.reduce((count, month) => count + Object.values(Object.values(month)[0]).reduce((weekCount, week) => weekCount + week.length, 0), 0);
                logEntry.details = `Dados tratados para professionalId=${filterId || 'todos'}. Itens retornados: ${totalItems}`;

            } catch (e) {
                logEntry.status = 'error';
                logEntry.error = e.message;
                if (!res.headersSent) {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ status: 'error', message: e.message }));
                }
            } finally {
                await addExecutionLog(logEntry);
            }
        });
    }
    // Rota não encontrada
    else {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Endpoint não encontrado.' }));
    }
});

server.listen(PORT, () => {
    console.log(`Servidor de configuração rodando em ${APP_URL}`);
    console.log(`Endpoint de automação: POST para ${APP_URL}/webhook`);
    if (!fs.existsSync(DB_PATH)) {
        fs.writeFileSync(DB_PATH, JSON.stringify({ config: {}, executions: [] }, null, 2));
    }
});