"""Freeze 30 real Books to Scrape pages and their linked display assets for benchmarks."""
import base64
import concurrent.futures
import json
import re
import os
import subprocess
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin, urlparse
from urllib.request import urlopen

SOURCE = 'https://books.toscrape.com/'


class References(HTMLParser):
    def __init__(self, url):
        super().__init__()
        self.url = url
        self.pages = []
        self.files = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'a' and attrs.get('href'):
            href = urljoin(self.url, attrs['href'])
            if re.search(r'/catalogue/[^/]+_\d+/index\.html$', href):
                self.pages.append(href)
        if tag in ('img', 'script') and attrs.get('src'):
            self.files.append(urljoin(self.url, attrs['src']))
        if tag == 'link' and attrs.get('href') and 'stylesheet' in attrs.get('rel', ''):
            self.files.append(urljoin(self.url, attrs['href']))


def fetch(url):
    with urlopen(url, timeout=45) as response:
        return response.headers.get_content_type(), response.read()


def main(target):
    directory = Path(target)
    directory.mkdir(parents=True, exist_ok=True)
    pages = [SOURCE, urljoin(SOURCE, 'catalogue/page-2.html')]
    fetched = {}
    files = set()
    for url in list(pages):
        fetched[url] = fetch(url)
        parser = References(url)
        parser.feed(fetched[url][1].decode())
        pages.extend(parser.pages)
    pages = list(dict.fromkeys(pages))[:30]
    assert len(pages) == 30
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        remaining = [p for p in pages if p not in fetched]
        fetched.update(zip(remaining, pool.map(fetch, remaining)))
        for url in pages:
            parser = References(url)
            parser.feed(fetched[url][1].decode())
            files.update(parser.files)
        while files:
            pending = sorted(files - fetched.keys())
            files.clear()
            for url, (mime, body) in zip(pending, pool.map(fetch, pending)):
                fetched[url] = (mime, body)
                if mime == 'text/css':
                    for href in re.findall(r'url\(\s*[\'\"]?([^\s\)\'\"]+)', body.decode()):
                        href = urljoin(url, href).split('#')[0]
                        if urlparse(href).netloc == urlparse(SOURCE).netloc:
                            files.add(href)
    records = []
    for url, (mime, body) in fetched.items():
        records.append(dict(kind='page' if url in pages else 'asset', url=url, requested=url,
                            type=mime, data=base64.b64encode(body).decode('ascii')))
    for count, name in [(3, 'books-three'), (30, 'books-thirty')]:
        # Both versions see exactly the same records in exactly the same order.
        selected = [r for r in records if r['kind'] != 'page' or r['url'] in pages[:count]]
        (directory / (name + '.json')).write_text(json.dumps(dict(source=SOURCE, records=selected)))
        print(name, count, 'pages', len(selected), 'records', flush=True)


def freeze_wordpress_capture(url, target):
    """Record real WP discovery and response aliases once before timing replay."""
    container = os.environ.get("LSE_SPEED_CONTAINER", "lse-speed-wp")
    if not re.fullmatch(r"lse-speed-[a-z0-9-]+", container):
        raise ValueError("Select the disposable speed lab.")
    probe = r'''
require "/var/www/html/wp-load.php";
wp_set_current_user(get_user_by("login", $argv[2])->ID);
$url = $argv[1];
$id = LSE_Capture::capture_start(["url" => $url])["capture"];
echo '{"source":', json_encode($url), ',"records":[';
$seq = 0;
$first = true;
try {
    do {
        $batch = LSE_Capture::capture_batch(["capture" => $id, "seq" => $seq]);
        foreach ($batch["records"] as $record) {
            if (!$first) echo ",";
            echo json_encode($record, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
            $first = false;
        }
        $seq = $batch["seq"];
    } while (!$batch["done"]);
    echo '],"warnings":', json_encode($batch["warnings"] ?? []),
        ',"failed_resources":', json_encode($batch["failed_resources"] ?? []),
        ',"truncated":', json_encode($batch["truncated"] ?? false), '}';
} finally {
    LSE_Capture::capture_cancel(["capture" => $id]);
}
'''
    destination = Path(target)
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_suffix(".pending")
    with temporary.open("wb") as stream:
        subprocess.run(["podman", "exec", "--user", "www-data", container, "php", "-r",
                        probe, url, os.environ.get("LSE_TEST_USER", "bench")],
                       stdout=stream, check=True)
    temporary.replace(destination)


if __name__ == '__main__':
    if sys.argv[1] == "--wordpress":
        freeze_wordpress_capture(sys.argv[2], sys.argv[3])
    else:
        main(sys.argv[1])
