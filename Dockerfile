FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080

COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY requirements-regwiki.txt ./
RUN apk add --no-cache python3 poppler-utils font-noto-cjk \
    && apk add --no-cache --virtual .python-build py3-pip \
    && python3 -m venv /opt/regwiki-python \
    && /opt/regwiki-python/bin/pip install --no-cache-dir -r requirements-regwiki.txt \
    && apk del .python-build
ENV REGWIKI_PYTHON=/opt/regwiki-python/bin/python

COPY server/ server/
COPY scripts/ scripts/
COPY migrations/ migrations/
COPY seeds/ seeds/
COPY config/pboc_branches.json config/safe_branches.json config/
COPY data/china-provinces.json data/china-provinces.json
COPY assets/reglens-logo.png assets/reglens-cover.jpg assets/regwiki-cover.jpg assets/reginsight-cover.jpg assets/regwiki-icon.svg assets/reginsight-icon.svg assets/
COPY regwiki-ybt3.html regwiki-viewer.html regwiki-viewer.js regwiki-viewer.css regwiki-reading.mjs reporting-directories.mjs model-settings.html model-settings.js index.html reglens.html reglens-ask.js reglens-ask.css regwiki.html regwiki-admin.html regwiki-admin.js reginsight.html reg-series.css reg-knowledge.css reg-knowledge.js app.js ui-upgrade.js trend-upgrade.js home-upgrade.js regulator-tabs.js risk-cloud.js penalty-metrics.js penalty-controls.js report.js report-core.mjs report.css styles.css overrides.css ./

EXPOSE 8080
CMD ["npm", "start"]
