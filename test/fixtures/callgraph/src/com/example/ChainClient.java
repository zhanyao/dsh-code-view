package com.example;

import java.util.List;

public class ChainClient {
  // selectById exercises the middle-substring content search.
  void chained(Repo repo) {
    repo.find().bar();
  }

  void inferred(Repo repo) {
    var found = repo.find();
    found.bar();
  }

  void lambda(List<Foo> items) {
    items.forEach(item -> item.bar());
  }

  void explicitLambda() {
    java.util.function.Consumer<Foo> consumer = (Foo value) -> value.bar();
  }
}