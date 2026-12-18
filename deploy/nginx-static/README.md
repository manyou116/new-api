# Nginx 直出静态文件

适用于外层 Nginx 和 App 副本在同一台 Linux 服务器上的部署。每次只发布一个应用镜像，无需过渡镜像。独立运行的网关仍使用默认的 `/new-api` 入口。

## 首次接入

1. **先保留当前版本的资源。** 把正在使用的两个前端构建产物放到宿主机的 `/srv/new-api-static/public`。后台使用 `static/` 和 `favicon.ico`，用户前台使用 `_factory/static/` 和 `_factory/favicon.svg`。旧镜像的后台资源内嵌在程序中，需要使用与该镜像一致的构建产物。首次迁移包已准备好这一步。不要把配置、用户文件、网页 HTML 或整个 `/data` 放进公开目录。
2. **先让 Nginx 接管，再更新 App。** 在外层站点的 `server` 中引入 [locations.conf](locations.conf)，确认 `nginx -t` 通过后平滑重载。保持原有网关代理、HTTPS 和 API 规则。确认旧首页引用的脚本和样式仍能访问。
3. 在 Swarm 配置的 `factory-app` 下添加启动入口和最后一行挂载，保留原有命令、挂载和其他设置。将 App、Core 和 Master 更新到同一个新镜像。只有 App 需要下面的入口和静态目录。

```yaml
  factory-app:
    entrypoint: ["/opt/new-api/entrypoint.sh"]
    command: --log-dir /app/logs
    volumes:
      - ./data:/data
      - ./logs:/app/logs
      - /srv/new-api-static:/srv/new-api-static
```

## 平时更新与回退

使用固定镜像标签，后续只改镜像版本。App 在监听端口前发布并校验本镜像的文件，校验失败会阻止该副本启动。脚本最后执行 `exec /new-api "$@"`，停止信号仍由网关处理。HTML、界面选择脚本和回调继续由网关处理。

回退到本方案之前的旧镜像时，同时恢复原来的 App 入口和挂载，保留 Nginx 静态目录。文件按路径复用，旧文件不会自动删除。清理时保留在用版本、回退版本和近期打开的页面可能引用的文件。发布时不要清空目录或使用带删除的同步命令。

目录需要支持本地文件锁和硬链接，Nginx 只需读取权限。若将 App 分散到多台服务器，须先确保它们与 Nginx 看到同一份文件。各节点上同名的本地目录不能互相同步。
