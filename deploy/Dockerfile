# 作者：Lethe；创建日期：2026-10-13。
ARG AUTOSHIP_BASE_IMAGE=docker.m.daocloud.io/library/alpine:3.23
FROM ${AUTOSHIP_BASE_IMAGE}
RUN apk add --no-cache ca-certificates tzdata
COPY entrypoint.sh /usr/local/bin/opsdeck-entrypoint
RUN chmod 0755 /usr/local/bin/opsdeck-entrypoint
WORKDIR /opt/autoship
# 镜像只保存运行环境，程序和页面通过只读目录挂载，日常更新无需重新构建镜像。
ENV TZ=Asia/Shanghai AUTOSHIP_DATA_DIR=/data AUTOSHIP_WEB_DIR=/opt/autoship/web AUTOSHIP_LISTEN=0.0.0.0:8088
USER 10001:10001
EXPOSE 8088
ENTRYPOINT ["/bin/sh", "/usr/local/bin/opsdeck-entrypoint"]
