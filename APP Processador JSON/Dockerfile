# Usar uma imagem oficial do Node.js como base
FROM node:18-alpine

# Definir o diretório de trabalho dentro do contentor
WORKDIR /app

# Copiar o package.json e o package-lock.json para o diretório de trabalho
COPY package*.json ./

# Instalar as dependências do projeto
RUN npm install

# Copiar o resto dos ficheiros da aplicação (server.js, index.html)
COPY . .

# Expor a porta em que a aplicação corre
EXPOSE 3000

# O comando para iniciar a aplicação quando o contentor arrancar
CMD [ "npm", "start" ]
