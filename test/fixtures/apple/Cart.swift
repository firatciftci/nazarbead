struct Cart {
  let prices: [Int]

  @inline(never)
  func readTotal(_ count: Int) -> Int {
    var total = 0
    for index in 0..<count {
      total += readPrice(index)
    }
    return total
  }

  @inline(__always)
  private func readPrice(_ index: Int) -> Int {
    prices[index]
  }
}

@main
enum Shop {
  @inline(never)
  static func pay(_ cart: Cart, _ count: Int) {
    print(cart.readTotal(count))
  }

  static func main() {
    pay(Cart(prices: [1, 2]), CommandLine.arguments.count + 4)
  }
}
