FROM postgres:16.16@sha256:3950ad7c3148ca2175ef1b6c36c9efbf78957ae8fbe8b3a5d7c35af50500382f
COPY journey/*.sql /release/journey/
COPY workspace/*.sql /release/workspace/
COPY workspace/iam/*.sql /release/workspace/iam/
COPY workspace/planning-v2/schema.sql /release/workspace/planning-v2/
COPY workspace/reporting/*.sql /release/workspace/reporting/
COPY workspace/project-prompts/schema.sql /release/workspace/project-prompts/
COPY workspace/bootstrap/schema.sql /release/workspace/bootstrap/
COPY workspace/context-pipeline/schema.sql /release/workspace/context-pipeline/
COPY infra/onboarding/database-entry.sh /usr/local/bin/autopm-database
COPY infra/onboarding/database-init.sh /docker-entrypoint-initdb.d/10-autopm.sh
RUN sed -i 's/\r$//' /usr/local/bin/autopm-database /docker-entrypoint-initdb.d/10-autopm.sh \
 && chmod 755 /usr/local/bin/autopm-database /docker-entrypoint-initdb.d/10-autopm.sh
ENTRYPOINT ["/usr/local/bin/autopm-database"]
CMD ["postgres"]
