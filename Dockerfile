FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node package.json desktop.mjs ./
COPY --chown=node:node desktop/ ./desktop/
COPY --chown=node:node web/ ./web/
RUN mkdir -p /data /sources && chown node:node /data /sources
USER node
EXPOSE 4317
HEALTHCHECK --interval=10s --timeout=4s --start-period=5s CMD ["node","-e","fetch('http://127.0.0.1:4317/api/version',{headers:{'X-Personal-Graph':'1'}}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
ENTRYPOINT ["node","desktop.mjs","--container","--data","/data"]
CMD ["--watch","/sources"]
