// 作者：Lethe；创建日期：2026-10-12。
package app

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"path"
	"strings"
)

const maxExpanded = uint64(8 << 30)

// isMacOSMetadata 识别 Finder 生成的资源分叉和目录元数据，不作为前端发布内容。
func isMacOSMetadata(name string) bool {
	for _, part := range strings.Split(name, "/") {
		if part == "__MACOSX" || part == ".DS_Store" || strings.HasPrefix(part, "._") {
			return true
		}
	}
	return false
}

// inspectArchive 在上传阶段完成路径、链接、重复文件和实际解压大小检查。
func inspectArchive(filename, kind string) (string, int64, error) {
	z, err := zip.OpenReader(filename)
	if err != nil {
		return "", 0, errors.New("文件不是有效的 ZIP/JAR")
	}
	defer z.Close()
	if len(z.File) == 0 || len(z.File) > 100000 {
		return "", 0, errors.New("压缩包为空或文件数量超过限制")
	}
	seen := map[string]bool{}
	var total uint64
	hasManifest := false
	html := map[string]bool{}
	for _, f := range z.File {
		name := f.Name
		if strings.ContainsAny(name, "\\\x00\r\n") || strings.HasPrefix(name, "/") || strings.Contains(name, ":") || strings.Contains("/"+name+"/", "/../") || path.Clean(name) == ".." || strings.HasPrefix(path.Clean(name), "../") {
			return "", 0, fmt.Errorf("压缩包包含不安全路径：%s", name)
		}
		clean := path.Clean(name)
		if seen[clean] {
			return "", 0, errors.New("压缩包包含重复路径")
		}
		seen[clean] = true
		if !f.Mode().IsRegular() && !f.FileInfo().IsDir() {
			return "", 0, errors.New("压缩包不允许软链接或特殊文件")
		}
		// 先校验路径、重复项和文件类型，再忽略 Mac 元数据，避免绕过安全检查。
		if kind == "site" && isMacOSMetadata(clean) {
			continue
		}
		if f.FileInfo().IsDir() {
			continue
		}
		if f.UncompressedSize64 > maxExpanded-total {
			return "", 0, errors.New("压缩包解压体积超过 8GB")
		}
		r, e := f.Open()
		if e != nil {
			return "", 0, e
		}
		n, e := io.Copy(io.Discard, io.LimitReader(r, int64(maxExpanded-total)+1))
		r.Close()
		if e != nil {
			return "", 0, errors.New("压缩包内容或校验码损坏")
		}
		total += uint64(n)
		if total > maxExpanded {
			return "", 0, errors.New("实际解压体积超过 8GB")
		}
		if clean == "META-INF/MANIFEST.MF" {
			hasManifest = true
		}
		if path.Base(clean) == "index.html" {
			html[clean] = true
		}
	}
	if kind == "jar" {
		if !hasManifest {
			return "", 0, errors.New("JAR 缺少 META-INF/MANIFEST.MF")
		}
		return "", int64(total), nil
	}
	if html["index.html"] {
		return "", int64(total), nil
	}
	if html["dist/index.html"] {
		for name := range seen {
			if isMacOSMetadata(name) {
				continue
			}
			if name != "dist" && !strings.HasPrefix(name, "dist/") {
				return "", 0, errors.New("dist 外层包含额外文件，请整理压缩包")
			}
		}
		return "dist", int64(total), nil
	}
	return "", 0, errors.New("前端包根目录或 dist 目录中缺少 index.html")
}
