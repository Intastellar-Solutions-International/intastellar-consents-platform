const path = require('path');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const Dotenv = require('dotenv-webpack');

const client = {
  entry: path.resolve(__dirname, 'index.js'),
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: '[name].bundle.js',
    publicPath: '/'
  },
  mode: "development",
  watch: true,
  watchOptions: {
    ignored: /node_modules/,
  },
  externals: {
    'react': 'React',
    'react-dom': 'ReactDOM',
    'react-router-dom': 'ReactRouterDOM'
  },
  devServer: {
    historyApiFallback: true,
    host: '0.0.0.0',           // optional: reachable from LAN too
    allowedHosts: ['cmp.inta.dev', '.inta.dev', 'inta.cmp'],
    // Forward /api/* to Vercel serverless (run `npm run dev:api` in another terminal, default port 3000).
    // Override with env: API_PROXY_TARGET=http://127.0.0.1:9999 npm start
    proxy: [
      {
        context: ['/api'],
        target: process.env.API_PROXY_TARGET || 'http://127.0.0.1:3000',
        changeOrigin: true,
        // Without the local API the proxy answered a bare 504, which looked
        // like an API bug (e.g. on the Spam protection pages).
        onError(err, req, res) {
          const target = process.env.API_PROXY_TARGET || 'http://127.0.0.1:3000';
          const hint = err.code === 'ECONNREFUSED'
            ? `The local API isn't running. Start it with: npm run dev:api (or set SHIELD_API=remote to use the live API for Spam protection).`
            : `The local API at ${target} failed: ${err.message}`;
          console.error(`[dev proxy] ${req.method} ${req.url} → ${target}: ${err.code || err.message}`);
          if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: hint }));
        },
      },
    ],
  },
  resolve: {
    modules: [
      'node_modules',
      path.resolve('node_modules')
    ]
  },
  module: {
    rules: [
      {
        test: /\.node$/,
        loader: "node-loader",
      },
      {
        test: /\.(jsx|js|ts)$/,
        include: path.resolve(__dirname),
        exclude: /node_modules/,
        use: [{
          loader: 'babel-loader',
          options: {
            presets: [
              '@babel/preset-env',
              '@babel/preset-react'
            ]
          }
        }]
      },
      {
        test: /\.(css)$/,
        include: path.resolve(__dirname, 'src'),
        // postcss-loader runs Tailwind (postcss.config.js); it only acts on
        // files with @tailwind directives (src/styles/tailwind.css).
        use: ["style-loader", "css-loader", "postcss-loader"],
      },
      {
        // rrweb-player ships its own stylesheet (node_modules), outside the
        // src-only rule above.
        test: /\.(css)$/,
        include: path.resolve(__dirname, 'node_modules/rrweb-player'),
        use: ["style-loader", "css-loader"],
      },
      {
        test: /\.(png|jpe?g|gif|svg)$/i,
        use: [
          {
            loader: 'file-loader',
          },
        ],
      },
      {
        // Help hub articles (src/help/articles/*.md) — bundled as plain text
        // and rendered by src/help/markdown.js.
        test: /\.md$/,
        include: path.resolve(__dirname, 'src/help'),
        type: 'asset/source',
      }
    ]
  },
};

// Standalone session-recording bundle (src/recorder-entry.js), served as a
// static /r.js asset alongside the SPA's own build output — NOT part of the
// dashboard bundle, and lazily loaded on customer sites by the embed script
// (api/a.js) only when recording is enabled and the visit is sampled in.
// Bundles rrweb fully (no externals) since it runs standalone on third-party
// pages, not inside this app.
const recorder = {
  entry: path.resolve(__dirname, 'src/recorder-entry.js'),
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: 'r.js',
    publicPath: '/',
  },
  mode: 'production',
  module: {
    rules: [
      {
        test: /\.(js|ts)$/,
        include: path.resolve(__dirname, 'src'),
        use: [{
          loader: 'babel-loader',
          options: { presets: ['@babel/preset-env'] },
        }],
      },
    ],
  },
};

module.exports = (env, argv) => {
  if (argv.mode === 'development') {
    client.devtool = 'source-map';
    client.mode = 'development';
    client.plugins = [
      new HtmlWebpackPlugin({
        template: "./index.html",
      }),
      new Dotenv({
        path: './.env', // Path to your .env file (default is './.env')
        safe: false,    // Set to true if you want to load a .env.example file for validation
      }),
    ]
  }

  if (argv.mode === 'production') {
    // Strip console.log from production bundles (warn/error stay, so real
    // problems still reach the console). pure_funcs drops the call but keeps
    // any side effects in its arguments. `passes: 2` is webpack's own default.
    const optimization = {
      minimizeOptions: {
        javascript: { compress: { passes: 2, pure_funcs: ['console.log'] } },
      },
    };
    client.optimization = optimization;
    recorder.optimization = optimization;

    client.mode = "production";
    client.output.filename = "bundle.js";
    client.plugins = [
      new HtmlWebpackPlugin({
        template: "./production.html",
      }),
      new Dotenv({
        path: './.env', // Path to your .env file (default is './.env')
        safe: false,    // Set to true if you want to load a .env.example file for validation
      }),

    ]

  }

  return [client, recorder];
};