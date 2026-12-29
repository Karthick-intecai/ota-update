# OpenBao for the production stack: keys on disk (integrated Raft storage, one node), sealed after
# every start until infra/prod/unseal.sh. Reached only on the stack network (no host port); TLS is
# off because traffic never leaves the Docker network.
storage "raft" {
  path    = "/openbao/file"
  node_id = "ota-1"
}

listener "tcp" {
  address     = "0.0.0.0:8200"
  tls_disable = true
}

api_addr      = "http://openbao:8200"
cluster_addr  = "http://openbao:8201"
disable_mlock = true
ui            = false
